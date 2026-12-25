import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { pickActiveRateCard } from "@/components/personnel/active-rate-card";
import type { PersonnelRateCard } from "@shared/ipc-types";

function card(id: number, effective_from: string): PersonnelRateCard {
  return {
    id,
    personnel_id: 1,
    effective_from,
    labor_rate: 10 * id,
    overtime_rate: 15 * id,
    cost_center_id: null,
    source_type: "manual",
    created_at: `${effective_from}T00:00:00Z`,
  };
}

describe("pickActiveRateCard", () => {
  beforeEach(() => vi.stubEnv("TZ", "Africa/Algiers"));
  afterEach(() => vi.unstubAllEnvs());

  const cards = [card(1, "2026-01-01"), card(2, "2026-12-25")];

  it("shows a card added just after midnight in Algeria at once", () => {
    // 00:30 on 25 December in Algeria, still the 24th in UTC.
    expect(pickActiveRateCard(cards, new Date("2026-12-24T23:30:00Z"))?.id).toBe(2);
  });

  it("keeps the card in force until local midnight", () => {
    expect(pickActiveRateCard(cards, new Date("2026-12-24T22:30:00Z"))?.id).toBe(1);
  });

  it("shows the last card added when a rate is corrected the same day", () => {
    const corrected = [card(2, "2026-12-25"), card(3, "2026-12-25"), card(1, "2026-01-01")];
    expect(pickActiveRateCard(corrected, new Date("2026-12-25T12:00:00Z"))?.id).toBe(3);
  });

  it("is empty when the first card starts later", () => {
    expect(
      pickActiveRateCard([card(2, "2026-12-25")], new Date("2026-12-24T12:00:00Z")),
    ).toBeNull();
  });
});
