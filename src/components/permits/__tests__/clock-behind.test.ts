import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n, initI18n, issueNamespacesReady } from "@/i18n";
import { appErrorReason } from "@/lib/app-error";
import { useAppToastStore } from "@/store/app-toast-store";
import { formatDateTime, formatTime } from "@/utils/formatters";

import { noticeClockBehind } from "../clock-behind";

const NOW = new Date("2026-12-23T10:00:00Z");
const shown = () => useAppToastStore.getState().items;

describe("noticeClockBehind", () => {
  beforeAll(async () => {
    await initI18n();
    await i18n.loadNamespaces("permits");
  });
  beforeEach(async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    await i18n.changeLanguage("fr");
    useAppToastStore.setState({ items: [] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("says the time recorded and by how much this PC is behind, until dismissed", async () => {
    noticeClockBehind("2026-12-23T10:03:20Z", "2026-12-23T10:03:20Z", "removal");
    const time = formatTime("2026-12-23T10:03:20Z", "fr");
    expect(shown()).toHaveLength(1);
    expect(shown()[0]).toMatchObject({
      title: `Enregistré à ${time}, heure du retrait du cadenas.`,
      description:
        "L'heure de ce poste a au moins 3 min de retard sur celle du poste qui a enregistré le retrait. Vérifiez l'heure des deux postes.",
      persistent: true,
    });

    await i18n.changeLanguage("en");
    noticeClockBehind("2026-12-23T10:01:00Z", "2026-12-23T10:01:00Z", "placement");
    expect(shown()[1]?.title).toMatch(/^Recorded at .+, the time the padlock was placed\.$/);
    expect(shown()[1]?.description).toContain("at least 1 min behind");
  });

  it("gives the date too when the record is of another day", () => {
    // A worker's own acknowledgement is never refused, however far apart the clocks are.
    noticeClockBehind("2026-12-25T10:00:00Z", "2026-12-25T10:00:00Z", "removal");
    const time = formatDateTime("2026-12-25T10:00:00Z", "fr");
    expect(shown()[0]?.title).toBe(`Enregistré le ${time}, heure du retrait du cadenas.`);
  });

  it("shows the refusal's time in the reader's time zone, not as stored", async () => {
    await issueNamespacesReady();
    for (const [code, param] of [
      ["PERMIT_REMOVAL_CLOCK_BEHIND", "removed_at"],
      ["PERMIT_PLACEMENT_CLOCK_BEHIND", "placed_at"],
      ["WO_CLOCK_BEHIND", "last"],
    ] as const) {
      const at = "2026-12-23T10:12:00Z";
      const reason = appErrorReason({
        code: "VALIDATION_FAILED",
        message: `Validation failed: ${code}`,
        details: [{ code, message: "dated later", params: { [param]: at } }],
      });
      expect(reason).toContain(
        `daté${param === "removed_at" ? "" : "e"} du ${formatDateTime(at, "fr")},`,
      );
      expect(reason).not.toContain(at);
    }
  });

  it("says nothing below a minute, for this PC's own time or for a time entered", () => {
    noticeClockBehind("2026-12-23T10:00:59Z", "2026-12-23T10:00:59Z", "removal");
    noticeClockBehind("2026-12-23T10:00:00Z", "2026-12-23T09:50:00Z", "removal");
    noticeClockBehind("2026-12-23T10:05:00Z", "2026-12-23T09:50:00Z", "removal");
    noticeClockBehind(null, "2026-12-23T10:05:00Z", "removal");
    noticeClockBehind("2026-12-23T10:05:00Z", null, "removal");
    expect(shown()).toHaveLength(0);
  });
});
