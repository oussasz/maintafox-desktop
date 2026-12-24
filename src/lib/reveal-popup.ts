/**
 * For a list drawn under its field: the dialog or page scrolls until the whole list shows.
 * The element takes `scroll-mb-24` so it also clears a dialog's bottom bar.
 */
export function revealPopup(node: HTMLElement | null): void {
  // Not every test environment draws a layout, hence the second guard.
  node?.scrollIntoView?.({ block: "nearest" });
}
