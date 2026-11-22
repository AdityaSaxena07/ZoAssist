import { Alert, Platform, type AlertButton } from "react-native";

let activeAlert = false;
let lastAlertTime = 0;
let lastAlertText = "";

/**
 * Installs an anti-looping Web Alert.alert polyfill.
 * - Suppresses identical rapid modal dialog loops (<1500ms).
 * - Distinguishes between dismissive buttons ("OK", "Cancel", "Dismiss", style: "cancel")
 *   and destructive/re-entrant actions (e.g. "Retry Payment").
 * - Schedules button callbacks asynchronously on the next event loop tick so state can settle.
 */
export function installWebAlertPolyfill(): void {
  if (Platform.OS !== "web") return;

  Alert.alert = (title: string, message?: string, buttons?: AlertButton[]) => {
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

      const cancelBtn = buttons.find(
        (b) =>
          b.style === "cancel" ||
          b.text?.toLowerCase() === "cancel" ||
          b.text?.toLowerCase() === "ok" ||
          b.text?.toLowerCase() === "dismiss" ||
          b.text?.toLowerCase() === "close",
      );
      const primaryBtn = buttons.find((b) => b !== cancelBtn && b.style !== "cancel") || buttons[0];
      const confirmed = win.confirm(text);
      const chosenBtn = confirmed ? primaryBtn : cancelBtn;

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
