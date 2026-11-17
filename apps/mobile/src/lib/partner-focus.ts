import { useCallback, useEffect, useState } from "react";
import * as ExpoRouter from "expo-router";

// Test suites often mock expo-router without useFocusEffect; treat the screen as
// always focused there. The choice is fixed per module load (stable hook order).
const useFocusEffectSafe: (effect: () => void | (() => void)) => void =
  typeof ExpoRouter.useFocusEffect === "function"
    ? ExpoRouter.useFocusEffect
    : (effect) => useEffect(effect, [effect]);

/**
 * True while this screen is the visible one. Stack screens stay mounted when the
 * worker moves on (e.g. dashboard -> active job), so polling should stop here.
 */
export function useIsScreenFocused(): boolean {
  const [focused, setFocused] = useState(true);
  useFocusEffectSafe(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  return focused;
}
