/**
 * "The stock moved": quantities, reservations or value changed in a store. The services announce it
 * once the movement is recorded, whatever screen asked for it; what shows stock on "Magasin &
 * achats" (header value, article list, open article) listens and is read again.
 */
const EVENT = "mf:stock-changed";

/** Passes on the answer of a recorded movement and announces it; a refused one is not announced. */
export async function announceStockChange<T>(movement: Promise<T>): Promise<T> {
  const recorded = await movement;
  if (typeof window !== "undefined") window.dispatchEvent(new Event(EVENT));
  return recorded;
}

/** Calls `onChange` after each stock movement; returns the unsubscribe function. */
export function onStockChanged(onChange: () => void): () => void {
  window.addEventListener(EVENT, onChange);
  return () => window.removeEventListener(EVENT, onChange);
}
