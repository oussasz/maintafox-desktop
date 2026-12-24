import { describe, expect, it } from "vitest";

import {
  type Pixels,
  analyseCompanyLogo,
  lookAtLogo,
  removeBackground,
} from "@/lib/company-logo-image";

type Rgba = [number, number, number, number];
const CLEAR: Rgba = [0, 0, 0, 0];
const TAUPE: Rgba = [190, 180, 165, 255];
const WHITE: Rgba = [255, 255, 255, 255];
const NAVY: Rgba = [20, 40, 80, 255];
const GREEN: Rgba = [34, 181, 115, 255];
const ORANGE: Rgba = [247, 148, 29, 255];
const GREY: Rgba = [232, 232, 232, 255];
const RED: Rgba = [138, 26, 43, 255];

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

/** Enlarged with soft edges, as the canvas does with a small file (colours weighed by alpha). */
function enlarged(p: Pixels, times: number): Pixels {
  const [width, height] = [p.width * times, p.height * times];
  const data = new Uint8ClampedArray(width * height * 4);
  const near = (v: number, max: number) => Math.min(max - 1, Math.max(0, v));
  for (let y = 0; y < height; y++) {
    const sy = (y + 0.5) / times - 0.5;
    const y0 = Math.floor(sy);
    for (let x = 0; x < width; x++) {
      const sx = (x + 0.5) / times - 0.5;
      const x0 = Math.floor(sx);
      for (let k = 0; k < 4; k++) {
        const at = (u: number, v: number) => {
          const i = (near(v, p.height) * p.width + near(u, p.width)) * 4;
          return ((p.data[i + k] ?? 0) * (k < 3 ? (p.data[i + 3] ?? 0) : 255)) / 255;
        };
        const top = at(x0, y0) * (1 - sx + x0) + at(x0 + 1, y0) * (sx - x0);
        const low = at(x0, y0 + 1) * (1 - sx + x0) + at(x0 + 1, y0 + 1) * (sx - x0);
        data[(y * width + x) * 4 + k] = top * (1 - sy + y0) + low * (sy - y0);
      }
      const i = (y * width + x) * 4;
      const alpha = Math.max(1, data[i + 3] ?? 0);
      for (let k = 0; k < 3; k++) data[i + k] = ((data[i + k] ?? 0) * 255) / alpha;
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
      markWidth: null,
      showName: true,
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
    expect(found).toMatchObject({ markWidth: 40, showName: false });
  });

  it("finds no icon in a name whose letters are evenly spaced", () => {
    const letters = [0, 1, 2, 3].map(
      (i) => [i * 40, 0, 30, 40, WHITE] as [number, number, number, number, Rgba],
    );
    expect(analyseCompanyLogo(picture(150, 40, CLEAR, letters))?.markWidth).toBeNull();
  });

  it("refuses an empty picture", () => {
    expect(analyseCompanyLogo(picture(20, 20, CLEAR, []))).toBeNull();
  });
});

type Shape = [number, number, number, number, Rgba];

describe("lookAtLogo", () => {
  const look = (p: Pixels) => {
    const found = lookAtLogo(p, 2);
    if (!found) throw new Error("empty");
    return found;
  };
  const alpha = (p: Pixels | null, x: number, y: number) => p?.data[(y * p.width + x) * 4 + 3];
  /** A large orange icon, and a much smaller name in dark letters. */
  const iconAndName: Shape[] = [
    [10, 10, 60, 60, ORANGE],
    ...[0, 1, 2, 3, 4].map((i): Shape => [90 + i * 16, 30, 8, 24, NAVY]),
  ];

  it("keeps the colours that read on navy", () => {
    for (const ground of [CLEAR, WHITE]) {
      const found = look(picture(80, 80, ground, [[10, 10, 60, 60, GREEN]]));
      expect(found.readsOnNavy).toBe(true);
      expect([found.original.width, found.original.height]).toEqual([60, 60]);
    }
    // A dark detail inside a light shape does not count.
    const badge = picture(80, 80, CLEAR, [
      [10, 10, 60, 60, ORANGE],
      [30, 30, 20, 20, NAVY],
    ]);
    expect(look(badge).readsOnNavy).toBe(true);
  });

  it("gives a white version when a dark name would vanish beside a large light icon", () => {
    for (const ground of [CLEAR, WHITE, GREY]) {
      const found = look(picture(180, 80, ground, iconAndName));
      expect(found.readsOnNavy).toBe(false);
      expect(found.onNavy).toBeNull();
      // The icon and a letter are white, nothing is left between them.
      expect([5, 85, 70].map((x) => alpha(found.white, x, 25))).toEqual([255, 255, 0]);
    }
  });

  it("removes a pale background, and keeps it on paper under a white drawing", () => {
    const green = look(picture(80, 80, GREY, [[20, 20, 40, 40, GREEN]]));
    expect(green).toMatchObject({ readsOnNavy: true, original: { width: 40, height: 40 } });
    const grey: Rgba = [190, 190, 190, 255];
    const white = look(picture(80, 80, grey, [[20, 20, 40, 40, WHITE]]));
    expect(white).toMatchObject({ readsOnNavy: false, original: { width: 80, height: 80 } });
    expect(white.white).not.toBeNull();
  });

  it("reads a white detail on beige as the background", () => {
    const beige: Rgba = [242, 232, 213, 255];
    const { white } = look(
      picture(120, 120, beige, [
        [20, 20, 80, 80, ORANGE],
        // The edge between white and orange has the beige of the background.
        [40, 40, 40, 40, beige],
        [42, 42, 36, 36, WHITE],
      ]),
    );
    expect([alpha(white, 5, 5), alpha(white, 40, 40)]).toEqual([255, 0]);
  });

  it("knows the background when the drawing reaches one corner", () => {
    const found = look(picture(80, 80, WHITE, [[0, 0, 40, 40, RED]]));
    expect(found).toMatchObject({ readsOnNavy: false, original: { width: 40, height: 40 } });
    expect(found.white).not.toBeNull();
  });

  it("proposes nothing of a picture without a plain background", () => {
    const uneven = picture(80, 80, WHITE, [
      [0, 0, 80, 20, GREY],
      [0, 0, 20, 20, [190, 190, 190, 255]],
      [60, 60, 20, 20, [160, 160, 160, 255]],
      [30, 30, 20, 20, NAVY],
    ]);
    expect(look(uneven)).toMatchObject({ readsOnNavy: false, onNavy: null, white: null });
  });

  it("takes off a white card inside a transparent picture", () => {
    const card = picture(200, 100, CLEAR, [
      [10, 10, 180, 80, WHITE],
      ...iconAndName.map(([x, y, w, h, c]): Shape => [x + 10, y + 5, w, h, c]),
    ]);
    const found = look(card);
    expect(found.readsOnNavy).toBe(false);
    expect(found.onNavy).toBeNull();
    expect([5, 85, 70].map((x) => alpha(found.white, x, 25))).toEqual([255, 255, 0]);
    // The logo can be a white shape itself.
    expect(look(picture(80, 80, CLEAR, [[10, 10, 60, 60, WHITE]])).readsOnNavy).toBe(true);
  });

  it("keeps a coloured background, and its light drawing when it is made white", () => {
    const shape: Shape[] = [[30, 30, 20, 20, WHITE]];
    expect(look(picture(80, 80, GREEN, shape))).toMatchObject({
      readsOnNavy: true,
      original: { width: 80, height: 80 },
    });
    const dark = look(picture(80, 80, RED, shape));
    expect(dark).toMatchObject({ readsOnNavy: false, original: { width: 80, height: 80 } });
    expect(dark.white).toMatchObject({ width: 20, height: 20 });
    expect(dark.onNavy).not.toBeNull();
  });

  it("sees a dark logo behind the pale fringe of a bad cut-out", () => {
    const fringe = picture(180, 80, CLEAR, [
      [8, 8, 44, 64, WHITE],
      [10, 10, 40, 60, NAVY],
      [68, 8, 104, 64, WHITE],
      [70, 10, 100, 60, NAVY],
    ]);
    expect(look(fringe)).toMatchObject({ readsOnNavy: false, onNavy: null });
  });

  it("does not take a soft shadow on white for a light logo", () => {
    const shadow = [...Array(12).keys()].map((i): Shape => {
      const grey = 245 - i * 10;
      return [8 + i, 8 + i, 104 - 2 * i, 104 - 2 * i, [grey, grey, grey, 255]];
    });
    const soft = picture(120, 120, WHITE, [...shadow, [20, 20, 80, 80, ORANGE]]);
    expect(look(soft)).toMatchObject({ readsOnNavy: false, onNavy: null });
  });

  it("takes off a pale card that stands on white paper", () => {
    const beige: Rgba = [242, 232, 213, 255];
    const grey: Rgba = [150, 150, 150, 255];
    for (const card of [beige, grey]) {
      const letters = look(
        picture(220, 120, WHITE, [
          [10, 10, 200, 100, card],
          [60, 40, 20, 40, NAVY],
          [100, 40, 20, 40, NAVY],
        ]),
      );
      expect(letters).toMatchObject({ readsOnNavy: false, onNavy: null });
      expect(letters.white).toMatchObject({ width: 60, height: 40 });
      expect([alpha(letters.white, 5, 20), alpha(letters.white, 30, 20)]).toEqual([255, 0]);
    }
    const shape = look(
      picture(220, 120, WHITE, [
        [10, 10, 200, 100, beige],
        [60, 30, 60, 60, ORANGE],
      ]),
    );
    expect(shape).toMatchObject({ readsOnNavy: true, original: { width: 60, height: 60 } });
  });

  it("finds the card of a small file, enlarged with soft edges", () => {
    const beige: Rgba = [242, 232, 213, 255];
    const grey: Rgba = [150, 150, 150, 255];
    // Two lines of thin strokes, like small letters: 40 to 260 wide, 32 to 88 high.
    const strokes = (colour: Rgba): Shape[] =>
      [32, 64].flatMap((y) =>
        [...Array(37).keys()].map((i): Shape => [40 + i * 6, y, 3, 24, colour]),
      );
    for (const [card, ink] of [
      [beige, NAVY],
      [beige, RED],
      [beige, ORANGE],
      [grey, NAVY],
      [grey, WHITE],
    ] as const) {
      const shapes: Shape[] = [[10, 10, 280, 100, card], ...strokes(ink)];
      const paper = lookAtLogo(enlarged(picture(300, 120, WHITE, shapes), 4), 8);
      const clear = lookAtLogo(enlarged(picture(300, 120, CLEAR, shapes), 4), 8);
      // The size of the strokes, not of the card, and only half of it white.
      for (const found of [paper, clear]) {
        expect(found?.white?.width).toBeLessThan(900);
        expect(found?.white?.height).toBeLessThan(240);
        const white = found?.white?.data ?? new Uint8ClampedArray();
        const on = white.filter((v, i) => i % 4 === 3 && v > 0).length / (white.length / 4);
        expect(on).toBeGreaterThan(0.25);
        expect(on).toBeLessThan(0.65);
        if (found?.readsOnNavy) expect(found.original.width).toBeLessThan(900);
        if (found?.onNavy) expect(found.onNavy.width).toBeLessThan(900);
      }
    }
  });

  it("keeps a thin frame and a line at the edge of a card", () => {
    const bars = (colour: Rgba): Shape[] =>
      [...Array(12).keys()].map((i): Shape => [50 + i * 16, 45, 8, 30, colour]);
    const frame = (width: number, colour: Rgba): Shape[] => [
      [10, 10, 280, 100, colour],
      [10 + width, 10 + width, 280 - 2 * width, 100 - 2 * width, WHITE],
    ];
    for (const colour of [ORANGE, NAVY, RED]) {
      const shapes = [...frame(1, colour), ...bars(colour)];
      const small = lookAtLogo(enlarged(picture(300, 120, WHITE, shapes), 4), 8);
      expect(small?.original.width).toBeGreaterThanOrEqual(1112);
      expect(small?.original.height).toBeGreaterThanOrEqual(392);
      const sharp = look(picture(300, 120, WHITE, [...frame(2, colour), ...bars(colour)]));
      expect(sharp.original).toMatchObject({ width: 280, height: 100 });
    }
    // A line along the bottom of a card, on transparent and on paper.
    const beige: Rgba = [242, 232, 213, 255];
    for (const [around, card] of [
      [CLEAR, WHITE],
      [WHITE, beige],
    ] as const) {
      const shapes: Shape[] = [[10, 10, 280, 100, card], [10, 108, 280, 2, ORANGE], ...bars(NAVY)];
      const found = lookAtLogo(enlarged(picture(300, 120, around, shapes), 4), 8);
      expect(found?.original.width).toBeGreaterThanOrEqual(1112);
      expect(found?.original.height).toBeGreaterThan(250);
      expect(found?.original.height).toBeLessThan(300);
    }
  });

  it("never loses a frame from the stored original, whatever its width, ground or size", () => {
    const beige: Rgba = [242, 232, 213, 255];
    const words = [...Array(12).keys()].map((i): Shape => [30 + i * 8, 28, 4, 14, NAVY]);
    const lost: string[] = [];
    for (const [at, around] of [
      ["transparent", CLEAR],
      ["paper", WHITE],
      ["edge", null],
    ] as const) {
      for (const inside of [WHITE, beige]) {
        for (const colour of [ORANGE, NAVY, RED, TAUPE]) {
          for (const width of [1, 2, 4, 6, 10]) {
            // Enlarged, a few of them: it is slow.
            const few = (width === 1 || width === 6) && (colour === ORANGE || colour === TAUPE);
            for (const times of few ? [1, 4] : [1]) {
              const margin = around ? 5 : 0;
              const [w, h] = [150 - 2 * margin, 70 - 2 * margin];
              const p = picture(150, 70, around ?? colour, [
                [margin, margin, w, h, colour],
                [margin + width, margin + width, w - 2 * width, h - 2 * width, inside],
                ...words,
              ]);
              const kept = lookAtLogo(times === 1 ? p : enlarged(p, times), 2 * times)?.original;
              if (!kept || kept.width < (w - 2) * times || kept.height < (h - 2) * times) {
                const size = kept ? `${kept.width}x${kept.height}` : "nothing";
                lost.push(`${at} ${inside.join()} ${colour.join()} ${width} x${times}: ${size}`);
              }
            }
          }
        }
      }
    }
    expect(lost).toEqual([]);
  });

  it("keeps heavy white letters near the edge of a coloured tile", () => {
    const letters = [0, 1, 2, 3, 4].map((i): Shape => [12 + i * 26, 12, 22, 46, WHITE]);
    const tile = picture(150, 70, CLEAR, [[5, 5, 140, 60, ORANGE], ...letters]);
    const kept = lookAtLogo(enlarged(tile, 4), 8)?.original;
    const data = kept?.data ?? new Uint8ClampedArray();
    let white = 0;
    for (let i = 0; i < data.length; i += 4) {
      if ((data[i + 2] ?? 0) > 200 && (data[i + 3] ?? 0) > 200) white += 1;
    }
    expect(white / (data.length / 4)).toBeGreaterThan(0.5);
  });

  it("finds a pale card inside a coloured border", () => {
    const beige: Rgba = [242, 232, 213, 255];
    const shapes: Shape[] = [
      [10, 10, 280, 100, ORANGE],
      [12, 12, 276, 96, beige],
      ...[...Array(12).keys()].map((i): Shape => [50 + i * 16, 45, 8, 30, NAVY]),
    ];
    const white = lookAtLogo(enlarged(picture(300, 120, WHITE, shapes), 4), 8)?.white;
    const data = white?.data ?? new Uint8ClampedArray();
    const on = data.filter((v, i) => i % 4 === 3 && v > 0).length / (data.length / 4);
    expect(on).toBeGreaterThan(0.1);
    expect(on).toBeLessThan(0.4);
  });

  it("keeps a flat light colour near the background's", () => {
    const silver: Rgba = [192, 192, 192, 255];
    expect(look(picture(120, 120, WHITE, [[30, 30, 60, 60, silver]])).readsOnNavy).toBe(true);
    // An own white version on a plain light grey.
    const own = look(picture(120, 120, [200, 200, 200, 255], [[30, 30, 60, 60, WHITE]]));
    expect(own.onNavy).toMatchObject({ width: 60, height: 60 });
  });

  it("keeps a yellow background: it is a colour, not paper", () => {
    const yellow: Rgba = [255, 255, 0, 255];
    const found = look(picture(80, 80, yellow, [[20, 20, 40, 40, NAVY]]));
    expect(found).toMatchObject({ readsOnNavy: true, original: { width: 80, height: 80 } });
    // A plain grey one is a plate on navy.
    const grey: Rgba = [150, 150, 150, 255];
    expect(look(picture(80, 80, grey, [[20, 20, 40, 40, NAVY]])).readsOnNavy).toBe(false);
  });

  it("cuts the light drawing out of a dark tile with sharp edges", () => {
    const tile = picture(100, 100, CLEAR, [
      [10, 10, 80, 80, RED],
      [35, 35, 30, 30, WHITE],
    ]);
    const { white } = look(tile);
    expect([alpha(white, 5, 5), alpha(white, 40, 40)]).toEqual([255, 0]);
  });

  it("is null for an empty picture", () => {
    expect(lookAtLogo(picture(20, 20, WHITE, []), 2)).toBeNull();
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
  it("leaves the see-through pixels alone", () => {
    const speck = picture(40, 40, WHITE, [
      [10, 10, 20, 20, NAVY],
      [2, 2, 2, 2, CLEAR],
    ]);
    expect(removeBackground(speck, WHITE, 2).data[(2 * 40 + 2) * 4 + 3]).toBe(0);
  });
});
