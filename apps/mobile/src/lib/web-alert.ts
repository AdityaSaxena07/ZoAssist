import { Alert, Platform, type AlertButton, type AlertOptions } from "react-native";

let activeAlert = false;
let lastAlertTime = 0;
let lastAlertText = "";

/**
 * Installs an anti-looping Web Alert.alert polyfill.
 * - Suppresses identical rapid modal dialog loops (<1500ms).
 * - Distinguishes between dismissive buttons ("Cancel", "Dismiss", "Close", style: "cancel")
 *   and affirmative/re-entrant actions (e.g. "Retry Payment", "Delete").
 * - Formats multi-button browser confirm() with explicit button labels so user intent is clear.
 * - Invokes options.onDismiss on cancel/dismiss if provided.
 * - Schedules button callbacks asynchronously on the next event loop tick so UI state can settle.
 */
export function installWebAlertPolyfill(): void {
  if (Platform.OS !== "web") return;

  Alert.alert = (
    title: string,
    message?: string,
    buttons?: AlertButton[],
    options?: AlertOptions,
  ) => {
    const text = [title, message].filter(Boolean).join("\n\n");
    const win = typeof globalThis !== "undefined" ? (globalThis as any).window : undefined;
    if (!win) return;

    const now = Date.now();
    // Anti-loop gate: suppress identical repeating alerts within 1.5s
    if (activeAlert || (text === lastAlertText && now - lastAlertTime < 1500)) {
      console.warn("[Alert.alert] Suppressed repeating alert:", title);
      return;
    }

    lastAlertText = text;
    lastAlertTime = now;
    activeAlert = true;

    try {
      if (!buttons || buttons.length <= 1) {
        win.alert(text);
        const singleBtn = buttons?.[0];
        if (singleBtn?.onPress) {
          setTimeout(() => {
            try {
              singleBtn.onPress!();
            } catch (err) {
              console.error("[Alert.alert] Button callback error:", err);
            }
          }, 0);
        }
        return;
      }

      // Multi-button confirm: separate dismissive action from affirmative action
      const dismissBtn = buttons.find(
        (b) =>
          b.style === "cancel" ||
          ["cancel", "dismiss", "close", "no"].includes(b.text?.toLowerCase() ?? ""),
      );
      const actionBtn = buttons.find((b) => b !== dismissBtn) || buttons[0];

      // Format browser confirm prompt with explicit button mapping
      const promptText = dismissBtn && actionBtn
        ? `${text}\n\n[OK = ${actionBtn.text ?? "OK"}, Cancel = ${dismissBtn.text ?? "Cancel"}]`
        : text;

      const confirmed = win.confirm(promptText);
      const chosenBtn = confirmed ? actionBtn : dismissBtn;

      if (!confirmed && options?.onDismiss) {
        try {
          options.onDismiss();
        } catch (err) {
          console.error("[Alert.alert] onDismiss callback error:", err);
        }
      }

      if (chosenBtn?.onPress) {
        setTimeout(() => {
          try {
            chosenBtn.onPress!();
          } catch (err) {
            console.error("[Alert.alert] Button callback error:", err);
          }
        }, 0);
      }
    } finally {
      setTimeout(() => {
        activeAlert = false;
      }, 100);
    }
  };
}

export function resetWebAlertStateForTesting(): void {
  activeAlert = false;
  lastAlertTime = 0;
  lastAlertText = "";
}
