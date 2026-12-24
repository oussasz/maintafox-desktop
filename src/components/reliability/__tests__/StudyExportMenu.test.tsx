import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CsvCell } from "@/export/csv";
import type { ReliabilityStudy } from "@/services/reliability-study-service";

const { saveCsv, fmecaLoad, rcmLoad } = vi.hoisted(() => ({
  saveCsv: vi.fn(async (..._args: unknown[]) => "report.csv"),
  fmecaLoad: vi.fn(),
  rcmLoad: vi.fn(),
}));

vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t, i18n: { language: "fr" } }) };
});
vi.mock("@/hooks/use-formatters", () => ({
  useFormatters: () => ({
    formatNumber: String,
    formatDecimal: String,
    formatCurrency: String,
    formatDate: String,
    formatDateTime: String,
    currencyCode: "DZD",
  }),
}));
vi.mock("@/export/csv", () => ({ saveCsvWithDialog: saveCsv }));
vi.mock("@/services/reliability-model-service", () => ({
  getReliabilityStudyFmeca: fmecaLoad,
  getReliabilityStudyRcm: rcmLoad,
}));
vi.mock("@/services/reliability-study-service", () => ({
  getReliabilityStudyLifeAnalysis: vi.fn(async () => ({ fit: null, cost_currency_code: null })),
  listReliabilityStudyDecisions: vi.fn(async () => []),
}));

import { StudyExportMenu } from "../study/StudyExportMenu";

const study = {
  id: 7,
  title: "Pompes",
  method: "fmeca",
  assets: [],
} as unknown as ReliabilityStudy;

async function exportCsv(scope: "study" | "note") {
  render(<StudyExportMenu study={study} scope={scope} label="export" />);
  fireEvent.keyDown(screen.getByRole("button", { name: "export" }), { key: "Enter" });
  fireEvent.click(screen.getByRole("menuitem", { name: "rams.export.csv" }));
  await waitFor(() => expect(saveCsv).toHaveBeenCalled());
  return saveCsv.mock.calls[0]?.[2] as CsvCell[][];
}

describe("StudyExportMenu", () => {
  beforeEach(() => {
    saveCsv.mockClear();
    fmecaLoad.mockReset();
    rcmLoad.mockReset();
  });

  it("still exports the study and says which worksheet failed to load", async () => {
    fmecaLoad.mockRejectedValue(new Error("PERMISSION_DENIED"));
    rcmLoad.mockResolvedValue({ rows: [], rows_to_review: 0, time_basis: "operating" });
    const cells = (await exportCsv("study")).flat();
    expect(cells).toContain("rams.export.fmecaMissing");
    expect(cells).not.toContain("rams.export.rcmMissing");
    expect(cells).toContain("rams.rcm.emptyTitle");
  });

  it("does not read the worksheets for the decision note", async () => {
    await exportCsv("note");
    expect(fmecaLoad).not.toHaveBeenCalled();
    expect(rcmLoad).not.toHaveBeenCalled();
  });
});
