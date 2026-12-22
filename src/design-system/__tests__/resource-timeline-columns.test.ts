/**
 * Column shading of the planning Gantt, read from the two real stylesheets (the component tests mock
 * the library, so they cannot see what its own stylesheet paints).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** In the order ResourceTimeline.tsx imports them. */
const STYLESHEETS = [
  "node_modules/react-calendar-timeline/dist/style.css",
  "src/design-system/resource-timeline.css",
];
const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];

interface Rule {
  selector: string;
  background: string;
}

const styles: HTMLStyleElement[] = [];
/** Rules that set a background, library first. */
let library: Rule[] = [];
let all: Rule[] = [];

function backgroundRules(path: string): Rule[] {
  const style = document.createElement("style");
  style.textContent = readFileSync(resolve(process.cwd(), path), "utf8");
  document.head.append(style);
  styles.push(style);
  return [...(style.sheet?.cssRules ?? [])].flatMap((rule) => {
    if (!("selectorText" in rule)) return [];
    const { selectorText, style: declared } = rule as CSSStyleRule;
    const background =
      declared.getPropertyValue("background") || declared.getPropertyValue("background-color");
    return background
      ? selectorText.split(",").map((selector) => ({ selector: selector.trim(), background }))
      : [];
  });
}

/** Every selector that can match a column is made of classes only: their number is its weight. */
const weight = (selector: string) => selector.split(".").length - 1;

/** The background the cascade gives a column carrying these classes. */
function columnBackground(rules: Rule[], ...classes: string[]): string | undefined {
  const root = document.createElement("div");
  root.className = "mf-resource-timeline";
  root.innerHTML = `<div class="react-calendar-timeline"><div class="rct-vertical-lines"><div class="rct-vl ${classes.join(" ")}"></div></div></div>`;
  const column = root.querySelector(".rct-vl");
  if (!column) throw new Error("no column");
  let winner: Rule | undefined;
  for (const rule of rules) {
    if (!column.matches(rule.selector)) continue;
    if (!winner || weight(rule.selector) >= weight(winner.selector)) winner = rule;
  }
  return winner?.background;
}

beforeAll(() => {
  const [first = [], second = []] = STYLESHEETS.map(backgroundRules);
  library = first;
  all = [...first, ...second];
});

afterAll(() => {
  for (const style of styles) style.remove();
});

describe("planning Gantt columns", () => {
  it("does not let the library shade Saturday and Sunday", () => {
    // The reason for the reset. If a new library version drops its band, the reset can go too.
    expect(columnBackground(library, "rct-day-0")).toBeTruthy();
    expect(columnBackground(library, "rct-day-6")).toBeTruthy();

    for (const day of WEEKDAYS) {
      expect(columnBackground(all, `rct-day-${day}`) ?? "transparent", `weekday ${day}`).toBe(
        "transparent",
      );
    }
  });

  it("shades a rest day of the site the same on any weekday", () => {
    for (const day of WEEKDAYS) {
      expect(columnBackground(all, `rct-day-${day}`, "mf-rt-col--rest-day"), `weekday ${day}`).toBe(
        "var(--rt-rest-day)",
      );
    }
  });

  it.each(["blocked", "critical", "partial", "restriction"])(
    "keeps the %s state visible on every weekday, rest day or not",
    (state) => {
      const expected = columnBackground(all, `mf-rt-col--${state}`);
      expect(expected).toBeTruthy();
      expect(expected).not.toBe("transparent");
      for (const day of WEEKDAYS) {
        const classes = [`rct-day-${day}`, `mf-rt-col--${state}`];
        expect(columnBackground(all, ...classes), `weekday ${day}`).toBe(expected);
        expect(columnBackground(all, ...classes, "mf-rt-col--rest-day"), `rest day ${day}`).toBe(
          expected,
        );
      }
    },
  );
});
