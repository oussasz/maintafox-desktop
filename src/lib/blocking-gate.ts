/**
 * Whether a blocking screen is shown (the forced lock removal acknowledgement at sign-in, the
 * update install lock, the session-lost overlay): the rest of the app is inert meanwhile, and
 * document-level shortcuts (Ctrl+K command palette) must open nothing under it.
 *
 * Several screens can overlap and close in any order, so the gate counts its holders: it stays
 * active until the last one releases (a single flag restored by each screen could switch it off
 * while another screen is still shown).
 */

let holders = 0;
let legacyActive = false;

/**
 * A blocking screen shows: the gate is active until the returned release is called (calling it
 * more than once releases once).
 */
export function acquireBlockingGate(): () => void {
  holders += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holders = Math.max(0, holders - 1);
  };
}

/**
 * Sets one extra holder on or off, independent of `acquireBlockingGate` holders. Kept for tests
 * that drive the gate directly; screens use `acquireBlockingGate`.
 */
export function setBlockingGateActive(value: boolean): void {
  legacyActive = value;
}

/** True while a blocking screen is shown: global shortcuts do nothing. */
export function isBlockingGateActive(): boolean {
  return holders > 0 || legacyActive;
}
