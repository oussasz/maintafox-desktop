import { beforeEach, describe, expect, it, vi } from "vitest";

const { list } = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock("@/services/urgency-scale-service", () => ({ listUrgencyLevels: list }));

import { urgencyLabelFor } from "@/components/common/urgency/use-urgency-scale";

import { refreshUrgencyScale, useUrgencyScaleStore } from "../urgency-scale-store";

const level = (code: string, label_fr: string, rank: number) => ({
  code,
  label_fr,
  label_en: code,
  rank,
});

beforeEach(() => {
  list.mockReset();
  useUrgencyScaleStore.setState({ levels: [], loaded: false, loading: false, error: null });
});

describe("the urgency scale read for a print", () => {
  it("gives each of two names asked together, from one read, never the code", async () => {
    list.mockResolvedValue([level("normal", "Normale", 4), level("high", "Élevée", 3)]);
    const names = await Promise.all([
      urgencyLabelFor("high", "fr"),
      urgencyLabelFor("normal", "fr"),
    ]);
    expect(names).toEqual(["Élevée", "Normale"]);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("reads again after a failed read", async () => {
    list.mockRejectedValueOnce(new Error("busy"));
    await expect(urgencyLabelFor("high", "fr")).rejects.toThrow("busy");
    expect(useUrgencyScaleStore.getState().loaded).toBe(false);
    list.mockResolvedValue([level("high", "Élevée", 3)]);
    expect(await urgencyLabelFor("high", "fr")).toBe("Élevée");
  });

  it("keeps the names already read when a later refresh fails", async () => {
    list.mockResolvedValueOnce([level("high", "Élevée", 3)]);
    await refreshUrgencyScale();
    list.mockRejectedValueOnce(new Error("busy"));
    await refreshUrgencyScale();
    expect(await urgencyLabelFor("high", "fr")).toBe("Élevée");
  });
});
