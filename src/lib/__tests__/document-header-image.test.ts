import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HEADER_IMAGE_MAX_BYTES, headerPicture } from "@/lib/document-header-image";

const LOGO = "data:image/png;base64,QUJD";
let size: [number, number] | null;
/** The answer of the window's canvas for a type and quality. */
let encode: (type: string, quality: number | undefined, width: number) => string;

/** What was drawn and encoded, in order. */
let steps: string[];

const data = (type: string, bytes: number) =>
  `data:${type};base64,${"A".repeat(Math.ceil(bytes / 3) * 4)}`;

beforeEach(() => {
  size = [1200, 400];
  vi.stubGlobal(
    "Image",
    class {
      naturalWidth = size?.[0] ?? 0;
      naturalHeight = size?.[1] ?? 0;
      onload?: () => void;
      onerror?: () => void;
      set src(_: string) {
        queueMicrotask(() => (size ? this.onload?.() : this.onerror?.()));
      }
    },
  );
  steps = [];
  const context = {
    globalCompositeOperation: "source-over",
    fillStyle: "",
    drawImage: () => steps.push("picture"),
    fillRect: () => steps.push(`${context.fillStyle} ${context.globalCompositeOperation}`),
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    context as unknown as RenderingContext,
  );
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(function (
    this: HTMLCanvasElement,
    type = "image/png",
    quality?: number,
  ) {
    steps.push(type);
    return encode(type, quality, this.width);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** As the Linux window answers: a PNG when asked for WebP. */
const withoutWebp = (png: number, jpeg: number) => (type: string) =>
  type === "image/jpeg" ? data(type, jpeg) : data("image/png", png);

describe("a picture of the document header", () => {
  it("is stored as WebP where the window can make it", async () => {
    encode = (type) => data(type, 3000);
    expect(await headerPicture(LOGO)).toEqual({ src: data("image/webp", 3000), width: 192 });
  });

  it("is stored as PNG on a window that cannot make WebP", async () => {
    encode = withoutWebp(3000, 2000);
    expect(await headerPicture(LOGO)).toEqual({ src: data("image/png", 3000), width: 192 });
  });

  it("becomes a JPEG there when the PNG is too heavy", async () => {
    encode = withoutWebp(HEADER_IMAGE_MAX_BYTES + 3, 2000);
    expect(await headerPicture(LOGO)).toMatchObject({ src: data("image/jpeg", 2000) });
    // JPEG has no transparency: white goes under the picture, after the PNG was made.
    expect(steps).toEqual([
      "picture",
      "image/webp",
      "image/png",
      "#ffffff destination-over",
      "image/jpeg",
    ]);
  });

  it("gets smaller until it fits, and keeps its printed width", async () => {
    encode = (type, _, width) => data(type, width > 200 ? HEADER_IMAGE_MAX_BYTES + 3 : 900);
    expect(await headerPicture(LOGO)).toMatchObject({ width: 192 });
  });

  it("says too heavy only when it is", async () => {
    encode = (type) => data(type, HEADER_IMAGE_MAX_BYTES + 3);
    expect(await headerPicture(LOGO)).toEqual({ problem: "tooHeavy" });
  });

  it("says that the file cannot be read", async () => {
    size = null;
    expect(await headerPicture(LOGO)).toEqual({ problem: "unreadable" });
    size = [0, 0];
    expect(await headerPicture(LOGO)).toEqual({ problem: "unreadable" });
  });

  it("says that this PC could not convert it", async () => {
    encode = () => "data:,";
    expect(await headerPicture(LOGO)).toEqual({ problem: "conversion" });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    expect(await headerPicture(LOGO)).toEqual({ problem: "conversion" });
  });
});
