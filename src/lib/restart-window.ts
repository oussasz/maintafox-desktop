/**
 * Restarts the window's page (the engine and its session keep running): every store, module cache
 * and open window of the page goes, whatever they are, so none has to be listed anywhere.
 */

/** Where the page starts again; null keeps its address (the phone app has one page, no routes). */
let homeAddress: string | null = null;

/** Set once by an app with routes: a restart lands on its home page, not on the open record. */
export function setHomeAddress(address: string): void {
  homeAddress = address;
}

export function restartWindow(): void {
  if (homeAddress !== null) window.history.replaceState(null, "", homeAddress);
  window.location.reload();
}
