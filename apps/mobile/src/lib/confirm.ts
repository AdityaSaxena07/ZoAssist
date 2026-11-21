import { Alert, Platform } from "react-native";

/** Browser dialogs, present only on web. */
const browser = globalThis as { confirm?: (message: string) => boolean; alert?: (message: string) => void };

/**
 * Two-button confirmation that also works on web, where react-native-web's
 * `Alert.alert` is a no-op (so a native-style confirm would never fire).
 */
export function confirmAction(opts: {
  title: string;
  message: string;
  confirmText: string;
  cancelText?: string;
  destructive?: boolean;
  onConfirm: () => void;
}): void {
  if (Platform.OS === "web" && typeof browser.confirm === "function") {
    if (browser.confirm(`${opts.title}\n\n${opts.message}`)) opts.onConfirm();
    return;
  }
  Alert.alert(opts.title, opts.message, [
    { text: opts.cancelText ?? "Not now", style: "cancel" },
    { text: opts.confirmText, style: opts.destructive ? "destructive" : "default", onPress: opts.onConfirm },
  ]);
}

/** Feedback message visible on every platform (react-native-web's Alert.alert is a no-op). */
export function notify(title: string, message: string): void {
  if (Platform.OS === "web" && typeof browser.alert === "function") {
    browser.alert(`${title}\n\n${message}`);
    return;
  }
  Alert.alert(title, message);
}
