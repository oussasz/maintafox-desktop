import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { act, render, screen } from "@testing-library/react";
import { Suspense } from "react";
import { useTranslation } from "react-i18next";
import { beforeAll, describe, expect, it } from "vitest";

import { i18n, initI18n } from "@/i18n";
import { lazyPage } from "@/i18n/lazy-page";
import { PAGE_NAMESPACES, loadPageNamespaces } from "@/i18n/page-namespaces";
import { findVisibleI18nKeys } from "@/test/find-visible-i18n-keys";

const SRC = join(__dirname, "..", "..");
const router = readFileSync(join(SRC, "router.tsx"), "utf8");

/** `lazyPage("Name", () => import("@/pages/…/Name"))` entries of the router. */
const routed = [
  ...router.matchAll(/lazyPage\("([^"]+)",\s*\(\) =>\s*import\("@\/pages\/([^"]+)"\)/g),
].map((m) => ({ page: m[1] as string, file: join(SRC, "pages", `${m[2]}.tsx`) }));

describe("routed pages wait for their translation namespaces", () => {
  it("no routed page is loaded with a bare React.lazy", () => {
    expect(router).not.toMatch(/\blazy\(/);
    expect(routed.length).toBeGreaterThan(30);
  });

  it("every routed page has an entry, and every entry is routed", () => {
    for (const { page } of routed) expect(PAGE_NAMESPACES, page).toHaveProperty(page);
    expect(Object.keys(PAGE_NAMESPACES).sort()).toEqual(
      [...new Set(routed.map((r) => r.page))].sort(),
    );
  });

  it("each useTranslation namespace written in a page file is declared for it", () => {
    for (const { page, file } of routed) {
      const source = readFileSync(file, "utf8");
      const used = [...source.matchAll(/useTranslation\(\s*(\[[^\]]*\]|"[^"]*")/g)].flatMap((m) =>
        [...(m[1] as string).matchAll(/"([^"]+)"/g)].map((n) => n[1] as string),
      );
      for (const ns of used) {
        if (["common", "shell", "errors", "validation", "formats", "auth"].includes(ns)) continue;
        expect(PAGE_NAMESPACES[page], `${page} uses "${ns}"`).toContain(ns);
      }
    }
  });

  it("the pages that list recorded changes wait for the work order statuses", () => {
    for (const page of ["SettingsPage", "WorkOrdersPage"]) {
      expect(PAGE_NAMESPACES[page], page).toEqual(expect.arrayContaining(["activity", "ot"]));
    }
  });

  it("every declared namespace has a French and an English locale file", () => {
    for (const [page, namespaces] of Object.entries(PAGE_NAMESPACES)) {
      for (const ns of namespaces) {
        for (const lng of ["fr", "en"]) {
          expect(
            existsSync(join(SRC, "i18n", "locale-data", lng, `${ns}.json`)),
            `${page}: ${lng}/${ns}`,
          ).toBe(true);
        }
      }
    }
  });
});

describe("a page never draws raw [ns.key]", () => {
  const firstKey = (() => {
    const fr = JSON.parse(
      readFileSync(join(SRC, "i18n", "locale-data", "fr", "help.json"), "utf8"),
    );
    const walk = (o: Record<string, unknown>, path: string[]): string => {
      for (const [k, v] of Object.entries(o)) {
        if (typeof v === "string") return [...path, k].join(".");
        if (v && typeof v === "object") return walk(v as Record<string, unknown>, [...path, k]);
      }
      throw new Error("no string key");
    };
    return walk(fr, []);
  })();

  function Probe() {
    const { t } = useTranslation("help");
    return <p data-testid="probe">{t(firstKey)}</p>;
  }

  beforeAll(async () => {
    initI18n();
    await i18n.changeLanguage("fr");
  });

  it("shows keys while the namespace is missing, and text once the page gate has loaded it", async () => {
    expect(i18n.hasResourceBundle("fr", "help")).toBe(false);

    // What the old route did: mount at once, namespace still on its way.
    const early = render(<Probe />);
    expect(findVisibleI18nKeys(early.container)).not.toEqual([]);
    early.unmount();

    // What `lazyPage` does: the namespaces are loaded before the page mounts.
    await act(async () => {
      await loadPageNamespaces("HelpPage");
    });
    render(<Probe />);
    expect(findVisibleI18nKeys(screen.getByTestId("probe"))).toEqual([]);
    expect(screen.getByTestId("probe").textContent).not.toContain("[");
  });

  it("lazyPage mounts the page only after its namespaces are loaded", async () => {
    // `help` is not loaded at start-up (it is not an issue namespace), so the first mount of a
    // page that reads it only has text if the gate waited for it.
    await act(async () => {
      i18n.removeResourceBundle("fr", "help");
      i18n.removeResourceBundle("en", "help");
    });
    expect(i18n.hasResourceBundle("fr", "help")).toBe(false);

    const Page = lazyPage("HelpPage", async () => ({ default: Probe }));
    render(
      <Suspense fallback={<p data-testid="loader">loading</p>}>
        <Page />
      </Suspense>,
    );
    const probes = await screen.findAllByTestId("probe");
    expect(findVisibleI18nKeys(probes[probes.length - 1] as Element)).toEqual([]);
  });
});
