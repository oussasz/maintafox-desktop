// Defects found in the phone walk of 2026-12-22 (0.9.5): the tab bar lost after a screen slid in,
// permit names in English in a refusal, and Android's bars not following a theme pinned in the app.

import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import { mobileI18n, type MobileT } from "../i18n";
import { applyAppearance } from "../lib/appearance";
import { reasonText } from "../lib/refusal";

describe("a screen sliding in does not widen the page", () => {
  // jsdom has no layout: proved on the phone; here the two declarations it rests on.
  it("clips the root horizontally, without making it a scroll container", () => {
    const css = readFileSync("src/mobile/mobile.css", "utf8");
    expect(css).toMatch(/#root\s*\{\s*overflow-x:\s*clip;\s*\}/);
  });

  it("keeps pinch zoom possible", () => {
    const html = readFileSync("mobile.html", "utf8");
    expect(html).not.toMatch(/user-scalable\s*=\s*(no|0)|maximum-scale/);
  });
});

describe("a refusal for missing permits", () => {
  const reason = {
    code: "PERMIT_TYPE_REQUIRED_TO_START",
    params: {
      missing_types: "hot_work, loto, radio",
      missing_type_names: "Hot work, LOTO, Tir radiographique",
    },
  };
  const bare = (text: string | null) => (text ?? "").replace(/[\u2066-\u2069]/g, "");

  it.each(["fr", "ar", "en"] as const)("names every missing type in %s", (language) => {
    const t = mobileI18n.getFixedT(language) as unknown as MobileT;
    const text = bare(reasonText(reason, t, language));
    for (const code of ["hot_work", "loto"]) expect(text).toContain(t(`wo.shippedPermit.${code}`));
    // A type the plant created keeps the name the plant typed.
    expect(text).toContain("Tir radiographique");
    if (language !== "en") expect(text).not.toContain("Hot work");
    if (language === "ar") expect(text).toContain("، ");
  });

  it("shows the engine's names as sent when they cannot be paired with their codes", () => {
    const t = mobileI18n.getFixedT("fr") as unknown as MobileT;
    const odd = { ...reason, params: { missing_types: "a", missing_type_names: "Haut, chaud" } };
    expect(bare(reasonText(odd, t, "fr"))).toContain("Haut, chaud");
  });
});

describe("Android's bars", () => {
  afterEach(() => {
    delete (window as { MaintafoxBars?: unknown }).MaintafoxBars;
    applyAppearance("system");
  });

  it("are told the theme chosen in the app", () => {
    const setTheme = vi.fn();
    (window as { MaintafoxBars?: unknown }).MaintafoxBars = { setTheme };
    applyAppearance("dark");
    applyAppearance("light");
    applyAppearance("system");
    expect(setTheme.mock.calls).toEqual([["dark"], ["light"], ["system"]]);
  });

  it("are left alone where the bridge does not exist", () => {
    expect(() => applyAppearance("dark")).not.toThrow();
  });
});
