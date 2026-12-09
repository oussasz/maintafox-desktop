import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/** Every .ts/.tsx source file of the app (tests excluded). */
function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== "__tests__" && name !== "node_modules") sources(p, out);
    } else if (/\.tsx?$/.test(name) && !/\.test\./.test(name)) {
      out.push(p);
    }
  }
  return out;
}

describe("the voyant is for equipment state only", () => {
  const files = sources(join(process.cwd(), "src"));

  it("only the shared status mark renders the voyant", () => {
    const offenders = files.filter(
      (f) =>
        !f.endsWith(join("components", "ui", "status-chip.tsx")) &&
        !f.endsWith(join("design-system", "tone.ts")) &&
        /<Voyant\b|mf-voyant/.test(readFileSync(f, "utf8")),
    );
    expect(offenders).toEqual([]);
  });

  it('only equipment call sites pass kind="equipment"', () => {
    const allowed = new Set([
      join("components", "assets", "AssetStatusBadge.tsx"),
      join("components", "dashboard", "home", "HomeEquipmentTiles.tsx"),
    ]);
    const offenders = files.filter(
      (f) =>
        /kind="equipment"/.test(readFileSync(f, "utf8")) &&
        ![...allowed].some((a) => f.endsWith(a)),
    );
    expect(offenders).toEqual([]);
  });
});
