import { describe, expect, it } from "vitest";

import { type Box, placeTourCard, TOUR_MARGIN } from "../tour-placement";

const CARD = { width: 336, height: 160 };

function overlaps(a: Box, b: Box): boolean {
  return (
    a.left < b.left + b.width &&
    b.left < a.left + a.width &&
    a.top < b.top + b.height &&
    b.top < a.top + a.height
  );
}

describe("placeTourCard", () => {
  const views = [
    { width: 900, height: 600 },
    { width: 1280, height: 720 },
    { width: 1920, height: 1080 },
  ];

  it("keeps the whole card in the window and off its target, wherever the target is", () => {
    for (const view of views) {
      for (let left = 0; left <= view.width - 40; left += 60) {
        for (let top = 0; top <= view.height - 34; top += 40) {
          for (const size of [
            { width: 34, height: 34 },
            { width: 160, height: 34 },
            { width: 240, height: 220 },
          ]) {
            const target = { left, top, ...size };
            const p = placeTourCard(target, CARD, view);
            expect(p.top).toBeGreaterThanOrEqual(TOUR_MARGIN);
            expect(p.left).toBeGreaterThanOrEqual(TOUR_MARGIN);
            expect(p.top + CARD.height).toBeLessThanOrEqual(view.height - TOUR_MARGIN);
            expect(p.left + CARD.width).toBeLessThanOrEqual(view.width - TOUR_MARGIN);
            if (p.side !== "over") {
              expect(overlaps({ top: p.top, left: p.left, ...CARD }, target)).toBe(false);
            }
          }
        }
      }
    }
  });

  it("puts the card under a wide bar and beside a tall list", () => {
    const view = { width: 1440, height: 900 };
    expect(placeTourCard({ top: 60, left: 300, width: 900, height: 34 }, CARD, view).side).toBe(
      "bottom",
    );
    expect(placeTourCard({ top: 60, left: 20, width: 240, height: 700 }, CARD, view).side).toBe(
      "right",
    );
  });

  it("lies over a target that fills the window, still whole", () => {
    const view = { width: 900, height: 600 };
    const p = placeTourCard({ top: 0, left: 0, width: 900, height: 600 }, CARD, view);
    expect(p.side).toBe("over");
    expect(p.top + CARD.height).toBeLessThanOrEqual(600 - TOUR_MARGIN);
  });
});
