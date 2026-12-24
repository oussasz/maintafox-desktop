import { describe, expect, it } from "vitest";

import { type Pixels, analyseCompanyLogo } from "@/lib/company-logo-image";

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
    expect(found).toEqual({
      crop: { x: 30, y: 20, width: 40, height: 50 },
      markWidth: null,
      showName: true,
      whitePlate: false,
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
    expect(found).toMatchObject({ markWidth: 40, showName: false, whitePlate: false });
  });

  it("finds no icon in a name whose letters are evenly spaced", () => {
    const letters = [0, 1, 2, 3].map(
      (i) => [i * 40, 0, 30, 40, WHITE] as [number, number, number, number, Rgba],
    );
    expect(analyseCompanyLogo(picture(150, 40, CLEAR, letters))?.markWidth).toBeNull();
  });

  it("asks for a white plate when the colours vanish on navy, or when the picture is white", () => {
    expect(analyseCompanyLogo(picture(60, 60, CLEAR, [[5, 5, 50, 50, NAVY]]))?.whitePlate).toBe(
      true,
    );
    const onWhite = analyseCompanyLogo(picture(60, 60, WHITE, [[20, 20, 20, 20, GREEN]]));
    expect(onWhite).toMatchObject({
      whitePlate: true,
      crop: { x: 20, y: 20, width: 20, height: 20 },
    });
  });

  it("keeps a picture with its own coloured background whole, without a plate", () => {
    const found = analyseCompanyLogo(picture(60, 60, NAVY, [[20, 20, 20, 20, WHITE]]));
    expect(found).toMatchObject({
      whitePlate: false,
      crop: { x: 0, y: 0, width: 60, height: 60 },
    });
  });

  it("refuses an empty picture", () => {
    expect(analyseCompanyLogo(picture(20, 20, CLEAR, []))).toBeNull();
  });
});
