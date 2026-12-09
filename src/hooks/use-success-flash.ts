import { useCallback, useEffect, useRef, useState } from "react";

/**
 * A short "it worked" moment for a button: `flash()` turns `ok` on for `ms` milliseconds
 * (default 1400), then off. Pair it with `<Button loading={busy} success={ok}>`: the label gives
 * way to a spinner while the action runs and to a check mark when it ends well.
 * Purely visual; call it only on the success path.
 */
export function useSuccessFlash(ms = 1400): [ok: boolean, flash: () => void] {
  const [ok, setOk] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const flash = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    setOk(true);
    timer.current = setTimeout(() => setOk(false), ms);
  }, [ms]);
  return [ok, flash];
}
