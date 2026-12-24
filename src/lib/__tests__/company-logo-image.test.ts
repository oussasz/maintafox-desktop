import { describe, expect, it } from "vitest";

import { type Pixels, analyseCompanyLogo, removeBackground } from "@/lib/company-logo-image";

type Rgba = [number, number, number, number];
const CLEAR: Rgba = [0, 0, 0, 0];
const WHITE: Rgba = [255, 255, 255, 255];
const NAVY: Rgba = [20, 40, 80, 255];
const GREEN: Rgba = [34, 181, 115, 255];

/** A picture of one background with rectangles `[x, y, width, height, colour]` on it. */
function picture(
  width: number,
  height: number,
  background: Rgba,
  shapes: [number, number, number, number, Rgba][],
): Pixels {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set(background, i * 4);
  for (const [x, y, w, h, colour] of shapes) {
    for (let row = y; row < y + h; row++) {
      for (let col = x; col < x + w; col++) data.set(colour, (row * width + col) * 4);
    }
  }
  return { data, width, height };
}

describe("analyseCompanyLogo", () => {
  it("cuts the empty margins and puts the name beside an icon", () => {
    const found = analyseCompanyLogo(picture(100, 100, CLEAR, [[30, 20, 40, 50, GREEN]]));
    const drawing = { x: 30, y: 20, width: 40, height: 50 };
    expect(found).toEqual({
      background: "none",
      drawing,
      crop: drawing,
      markWidth: null,
      showName: true,
      readsOnNavy: true,
    });
  });

  it("keeps a long logo as it is and finds the icon at its left", () => {
    // Icon 40 wide, gap 12, then letters 3 apart.
    const letters = [0, 1, 2, 3].map(
      (i) => [62 + i * 23, 20, 20, 30, WHITE] as [number, number, number, number, Rgba],
    );
    const found = analyseCompanyLogo(
      picture(200, 60, CLEAR, [[10, 10, 40, 40, GREEN], ...letters]),
    );
    expect(found).toMatchObject({ markWidth: 40, showName: false, readsOnNavy: true });
  });

  it("finds no icon in a name whose letters are evenly spaced", () => {
    const letters = [0, 1, 2, 3].map(
      (i) => [i * 40, 0, 30, 40, WHITE] as [number, number, number, number, Rgba],
    );
    expect(analyseCompanyLogo(picture(150, 40, CLEAR, letters))?.markWidth).toBeNull();
  });

  it("says when the colours vanish on navy, on a transparent or a white picture", () => {
    const read = (p: Pixels) => analyseCompanyLogo(p)?.readsOnNavy;
    expect(read(picture(60, 60, CLEAR, [[5, 5, 50, 50, NAVY]]))).toBe(false);
    expect(read(picture(60, 60, WHITE, [[5, 5, 50, 50, NAVY]]))).toBe(false);
    expect(read(picture(60, 60, WHITE, [[5, 5, 50, 50, GREEN]]))).toBe(true);
  });

  it("keeps a coloured background with the logo, and knows the drawing in it", () => {
    const whole = { x: 0, y: 0, width: 60, height: 60 };
    const drawing = { x: 20, y: 20, width: 20, height: 20 };
    const shape: [number, number, number, number, Rgba][] = [[20, 20, 20, 20, WHITE]];
    expect(analyseCompanyLogo(picture(60, 60, NAVY, shape))).toMatchObject({
      crop: whole,
      drawing,
      readsOnNavy: false,
    });
    expect(analyseCompanyLogo(picture(60, 60, GREEN, shape))).toMatchObject({
      crop: whole,
      readsOnNavy: true,
    });
  });

  it("refuses an empty picture", () => {
    expect(analyseCompanyLogo(picture(20, 20, CLEAR, []))).toBeNull();
  });
});

describe("removeBackground", () => {
  it("clears the background and the holes, and leaves no pale line on the edges", () => {
    // A navy ring on white; its edge pixels (column 9) are half white.
    const half: Rgba = [138, 148, 168, 255];
    const ring = picture(40, 40, WHITE, [
      [10, 10, 20, 20, NAVY],
      [15, 15, 10, 10, WHITE],
      [9, 10, 1, 20, half],
    ]);
    const { data } = removeBackground(ring, WHITE, 2);
    const at = (x: number, y: number) => [...data.slice((y * 40 + x) * 4, (y * 40 + x) * 4 + 4)];
    expect(at(2, 2)[3]).toBe(0);
    expect(at(20, 20)[3]).toBe(0);
    expect(at(12, 20)).toEqual(NAVY);
    const edge = at(9, 20);
    expect(edge[3]).toBeGreaterThan(90);
    expect(edge[3]).toBeLessThan(170);
    expect(edge[0]).toBeLessThan(60);
  });
});
