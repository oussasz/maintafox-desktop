import { describe, expect, it } from "vitest";

import type { Pixels } from "@/lib/company-logo-image";
import { whiteLogoMask } from "@/lib/company-logo-white";

type Rgb = [number, number, number];
const WHITE: Rgb = [255, 255, 255];
const NAVY: Rgb = [20, 48, 92];
const RED: Rgb = [138, 26, 43];
const SIZE = 120;

/** `colourAt` gives the colour of each pixel; null: transparent. */
function picture(colourAt: (x: number, y: number) => Rgb | null): Pixels {
  const data = new Uint8ClampedArray(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const c = colourAt(x, y);
      if (c) data.set([...c, 255], (y * SIZE + x) * 4);
    }
  }
  return { data, width: SIZE, height: SIZE };
}

const inside = (x: number, y: number, from: number, to: number) =>
  x >= from && x < to && y >= from && y < to;

const at = (mask: Uint8Array | null, x: number, y: number) => mask?.[y * SIZE + x];

describe("whiteLogoMask", () => {
  it("keeps the light drawing inside a dark shape, as see-through", () => {
    const emblem = picture((x, y) =>
      inside(x, y, 50, 70) ? WHITE : inside(x, y, 10, 110) ? RED : null,
    );
    const mask = whiteLogoMask(emblem, "none");
    expect(at(mask, 20, 20)).toBe(1);
    expect(at(mask, 60, 60)).toBe(0);
    expect(at(mask, 2, 2)).toBe(0);
  });

  it("keeps what is drawn inside the light part too", () => {
    const badge = picture((x, y) => {
      if (inside(x, y, 50, 70)) return NAVY;
      if (inside(x, y, 35, 85)) return WHITE;
      return inside(x, y, 10, 110) ? RED : null;
    });
    const mask = whiteLogoMask(badge, "none");
    expect([at(mask, 15, 60), at(mask, 40, 60), at(mask, 60, 60)]).toEqual([1, 0, 1]);
  });

  it("removes a white background and keeps two dark colours apart by a thin gap", () => {
    const halves = picture((x, y) => (!inside(x, y, 10, 110) ? WHITE : x < 60 ? NAVY : RED));
    const mask = whiteLogoMask(halves, WHITE);
    expect(at(mask, 2, 60)).toBe(0);
    expect(at(mask, 30, 60)).toBe(1);
    expect(at(mask, 90, 60)).toBe(1);
    expect([at(mask, 59, 60), at(mask, 60, 60)]).toEqual([0, 0]);
  });

  it("refuses shading, and a picture of many colours", () => {
    const shaded = picture((x, y) => (inside(x, y, 10, 110) ? [x * 2, 40, 250 - x * 2] : null));
    expect(whiteLogoMask(shaded, "none")).toBeNull();
    const photo = picture((x, y) => [
      (x * 37 + y * 91) % 256,
      (x * 53 + y * 17) % 256,
      (x * y) % 256,
    ]);
    expect(whiteLogoMask(photo, "none")).toBeNull();
  });
});
