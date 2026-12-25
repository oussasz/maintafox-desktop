import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { AssetLifeSummaryStrip } from "@/components/assets/history/AssetLifeSummaryStrip";
import type { AssetHistorySummary } from "@shared/ipc-types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { date?: string }) =>
      options?.date ? `${key} ${options.date}` : key,
  }),
}));

vi.mock("@/hooks/use-formatters", () => ({
  useFormatters: () => ({
    formatDate: (v: string) => v.slice(0, 10),
    formatNumber: (v: number) => String(v),
    formatPercent: (v: number) => `${v} %`,
  }),
}));

const SUMMARY: AssetHistorySummary = {
  asset_id: 1,
  created_at: "2026-11-01T00:00:00Z",
  commissioned_at: null,
  age_days: null,
  wo_count: 3,
  pm_count: 1,
  failure_count: 2,
  availability_percent: null,
  availability_period_end: null,
  availability_available_from: null,
};

describe("availability in the life summary of an asset", () => {
  it("shows the figure of the last 12 months with its end date", () => {
    render(
      <AssetLifeSummaryStrip
        summary={{
          ...SUMMARY,
          availability_percent: 97.5,
          availability_period_end: "2026-12-25T10:00:00Z",
        }}
      />,
    );
    expect(screen.getByText("97.5 %")).toBeInTheDocument();
    expect(screen.getByText("history.summary.availabilityAsOf 2026-12-25")).toBeInTheDocument();
  });

  it("gives the date it will be available for an asset followed for less than 90 days", () => {
    render(
      <AssetLifeSummaryStrip
        summary={{ ...SUMMARY, availability_available_from: "2027-01-30T00:00:00Z" }}
      />,
    );
    expect(screen.getByText("history.summary.availabilityFrom 2027-01-30")).toBeInTheDocument();
  });

  it("says what is missing otherwise", () => {
    render(<AssetLifeSummaryStrip summary={SUMMARY} />);
    expect(screen.getByText("history.summary.availabilityNone")).toBeInTheDocument();
  });
});
