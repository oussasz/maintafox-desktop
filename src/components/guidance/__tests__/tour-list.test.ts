/** Every tour points at marks that exist in the app, and has its texts in both languages. */
import { describe, expect, it } from "vitest";

import en from "@/i18n/locale-data/en/guidance.json";
import fr from "@/i18n/locale-data/fr/guidance.json";
import { defaultNavItems } from "@/navigation/nav-registry";

import { GUIDED_TOURS } from "../tour-list";
import { tourForPath } from "../tours";

const sources = Object.values(
  import.meta.glob<string>(["/src/**/*.tsx", "!/src/**/__tests__/**"], {
    query: "?raw",
    import: "default",
    eager: true,
  }),
).join("\n");

type Texts = Record<string, Record<string, { title: string; body: string }>>;

describe("the guided tours", () => {
  it.each(GUIDED_TOURS.map((tour) => [tour.id, tour] as const))("%s", (id, tour) => {
    expect(defaultNavItems.some((item) => item.key === tour.navKey)).toBe(true);
    expect(tour.stops.length).toBeGreaterThanOrEqual(3);
    expect(tour.stops.length).toBeLessThanOrEqual(5);
    for (const stop of tour.stops) {
      // The tabs of the store build their mark from the tab's name.
      const marked = stop.startsWith("stock-")
        ? sources.includes(`["${stop.slice(6)}", t(`) &&
          sources.includes("data-guide={`stock-${value}`}")
        : sources.includes(`"${stop}"`);
      expect(marked, `mark of ${stop}`).toBe(true);
    }
    for (const texts of [fr.tours, en.tours] as unknown as Texts[]) {
      expect(Object.keys(texts[id] ?? {}).sort()).toEqual([...tour.stops].sort());
    }
  });

  it("belongs to a screen, not to its records", () => {
    expect(tourForPath(GUIDED_TOURS, defaultNavItems, "/equipment")?.id).toBe("equipment");
    expect(tourForPath(GUIDED_TOURS, defaultNavItems, "/equipment/12")).toBeNull();
    expect(tourForPath(GUIDED_TOURS, defaultNavItems, "/")?.id).toBe("home");
  });
});
