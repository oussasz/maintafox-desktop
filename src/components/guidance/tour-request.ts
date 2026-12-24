/** Asks for the tour of the screen one navigates to (the help page's "Visiter cet écran"). */
export function tourRequest(tourId: string): { guidedTour: string } {
  return { guidedTour: tourId };
}

/** Whether the address one arrived at carries that request (`location.state`). */
export function isTourRequest(state: unknown, tourId: string): boolean {
  return (
    typeof state === "object" &&
    state !== null &&
    (state as { guidedTour?: unknown }).guidedTour === tourId
  );
}
