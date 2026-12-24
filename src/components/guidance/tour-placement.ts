/**
 * Where the card of a tour stop goes: beside the thing it explains, never on top of it, always
 * whole inside the window. Pure geometry, so it is tested without a browser.
 */
export interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

export type TourSide = "right" | "left" | "bottom" | "top" | "over";

export interface TourPlacement {
  side: TourSide;
  top: number;
  left: number;
  /** Where the pointer sits along the card's edge, from its top (sides) or left (above, below). */
  pointer: number;
}

/** Room between the lit frame and the card (the pointer lives in it). */
export const TOUR_GAP = 21;
/** The card never touches the edge of the window. */
export const TOUR_MARGIN = 13;
/** The pointer stays clear of the card's round corners. */
const POINTER_INSET = 34;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

export function placeTourCard(
  target: Box,
  card: { width: number; height: number },
  view: { width: number; height: number },
): TourPlacement {
  const right = target.left + target.width;
  const bottom = target.top + target.height;
  const needW = card.width + TOUR_GAP + TOUR_MARGIN;
  const needH = card.height + TOUR_GAP + TOUR_MARGIN;
  const centerX = target.left + target.width / 2;
  const centerY = target.top + target.height / 2;
  const topMax = Math.max(TOUR_MARGIN, view.height - card.height - TOUR_MARGIN);
  const leftMax = Math.max(TOUR_MARGIN, view.width - card.width - TOUR_MARGIN);

  // A wide target (a bar, a table) is read from above or below; a tall one from the side.
  const wide = target.width > target.height * 2;
  const order: TourSide[] = wide
    ? ["bottom", "top", "right", "left"]
    : ["right", "left", "bottom", "top"];
  const fits: Record<TourSide, boolean> = {
    right: view.width - right >= needW,
    left: target.left >= needW,
    bottom: view.height - bottom >= needH,
    top: target.top >= needH,
    over: true,
  };
  const side = order.find((s) => fits[s]) ?? "over";

  if (side === "right" || side === "left") {
    const top = clamp(centerY - card.height / 2, TOUR_MARGIN, topMax);
    return {
      side,
      top,
      left: side === "right" ? right + TOUR_GAP : target.left - TOUR_GAP - card.width,
      pointer: clamp(
        centerY - top,
        POINTER_INSET,
        Math.max(POINTER_INSET, card.height - POINTER_INSET),
      ),
    };
  }
  const left = clamp(centerX - card.width / 2, TOUR_MARGIN, leftMax);
  const pointer = clamp(
    centerX - left,
    POINTER_INSET,
    Math.max(POINTER_INSET, card.width - POINTER_INSET),
  );
  if (side === "bottom") return { side, top: bottom + TOUR_GAP, left, pointer };
  if (side === "top") return { side, top: target.top - TOUR_GAP - card.height, left, pointer };
  // No room on any side (the target fills the window): the card sits in its lower part, no pointer.
  return { side, top: topMax, left, pointer };
}
