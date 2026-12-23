import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n, initI18n } from "@/i18n";
import { useAppToastStore } from "@/store/app-toast-store";
import { formatTime } from "@/utils/formatters";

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

  it("says nothing below a minute, for this PC's own time or for a time entered", () => {
    noticeClockBehind("2026-12-23T10:00:59Z", "2026-12-23T10:00:59Z", "removal");
    noticeClockBehind("2026-12-23T10:00:00Z", "2026-12-23T09:50:00Z", "removal");
    noticeClockBehind("2026-12-23T10:05:00Z", "2026-12-23T09:50:00Z", "removal");
    noticeClockBehind(null, "2026-12-23T10:05:00Z", "removal");
    noticeClockBehind("2026-12-23T10:05:00Z", null, "removal");
    expect(shown()).toHaveLength(0);
  });
});
