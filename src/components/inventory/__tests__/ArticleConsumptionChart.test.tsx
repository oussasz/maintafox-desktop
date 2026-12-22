import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ArticleConsumptionChart } from "@/components/inventory/ArticleConsumptionChart";
import { getArticleConsumptionMonthly } from "@/services/inventory-service";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/hooks/use-formatters", () => ({
  useFormatters: () => ({
    formatYearMonth: (v: string) => v,
    formatNumber: (v: number) => String(v),
  }),
}));

vi.mock("@/services/inventory-service", () => ({ getArticleConsumptionMonthly: vi.fn() }));

const query = vi.mocked(getArticleConsumptionMonthly);

beforeEach(() => {
  query.mockReset();
});

describe("ArticleConsumptionChart", () => {
  it("lists each month and its quantity, decimals kept, in the table view", async () => {
    query.mockResolvedValue([
      { year_month: "2026-09", issued_qty: 2.5 },
      { year_month: "2026-11", issued_qty: 4 },
    ]);
    render(<ArticleConsumptionChart articleId={7} />);
    fireEvent.click(await screen.findByRole("tab", { name: "dataviz.table" }));
    expect(screen.getByRole("cell", { name: "2026-09" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "2,5" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "4" })).toBeInTheDocument();
    expect(query).toHaveBeenCalledWith(7, 12);
  });

  it("says there was no consumption, without an empty chart", async () => {
    query.mockResolvedValue([]);
    render(<ArticleConsumptionChart articleId={7} />);
    expect(await screen.findByText("article.consumption.empty")).toBeInTheDocument();
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
  });
});
