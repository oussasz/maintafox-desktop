import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SupplierArticleSource } from "@shared/ipc-types";

import { SupplierArticleSourcesSection } from "../SupplierArticleSourcesSection";
import { SupplierComparisonCard } from "../SupplierComparisonCard";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));
vi.mock("@/hooks/use-formatters", () => ({
  useFormatters: () => ({
    formatDate: (v: string | null) => v ?? "",
    formatDecimal: (v: number, d: number) => v.toFixed(d),
    formatNumber: (v: number) => String(v),
  }),
}));
vi.mock("@/components/PermissionGate", () => ({
  PermissionGate: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const svc = vi.hoisted(() => ({
  listSupplierArticleSources: vi.fn(),
  upsertSupplierArticleSource: vi.fn(),
}));
vi.mock("@/services/inventory-service", () => svc);

const source = (id: number, over: Partial<SupplierArticleSource> = {}): SupplierArticleSource => ({
  id,
  supplier_id: id,
  supplier_code: `S${id}`,
  supplier_name: `Supplier ${id}`,
  article_id: 4,
  article_code: "BRG-1",
  article_name: "Bearing",
  is_preferred: 0,
  priority: 1,
  lead_time_days: 5,
  unit_price_hint: 10,
  min_order_qty: 2,
  supplier_article_code: null,
  is_active: 1,
  created_at: "",
  updated_at: "",
  last_price: 11,
  avg_price: 12,
  last_purchase_at: null,
  currency_value_id: null,
  currency_label: "DZD",
  risk_level: "HIGH",
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  svc.listSupplierArticleSources.mockResolvedValue([source(1, { is_preferred: 1 }), source(2)]);
  svc.upsertSupplierArticleSource.mockResolvedValue({});
});

describe("SupplierArticleSourcesSection", () => {
  it("lists the sources of an article and makes another one preferred", async () => {
    const onChanged = vi.fn();
    render(<SupplierArticleSourcesSection articleId={4} onChanged={onChanged} />);
    expect(await screen.findByText(/S2/)).toBeInTheDocument();
    expect(screen.getByText("procurement.suppliers.sources.preferred")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "procurement.suppliers.sources.setPreferred" }),
    );
    await waitFor(() =>
      expect(svc.upsertSupplierArticleSource).toHaveBeenCalledWith(
        expect.objectContaining({ supplier_id: 2, article_id: 4, is_preferred: true }),
      ),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it("says when there is no source", async () => {
    svc.listSupplierArticleSources.mockResolvedValue([]);
    render(<SupplierArticleSourcesSection articleId={4} />);
    expect(await screen.findByText("procurement.suppliers.sources.empty")).toBeInTheDocument();
  });
});

describe("SupplierComparisonCard", () => {
  it("compares the active sources and sets the preferred one", async () => {
    const onPreferredChanged = vi.fn();
    render(<SupplierComparisonCard articleId={4} onPreferredChanged={onPreferredChanged} />);
    expect(await screen.findByText(/S2/)).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "procurement.suppliers.sources.setPreferred" }),
    );
    await waitFor(() => expect(onPreferredChanged).toHaveBeenCalled());
  });

  it("renders nothing with fewer than two active sources", async () => {
    svc.listSupplierArticleSources.mockResolvedValue([source(1)]);
    const { container } = render(<SupplierComparisonCard articleId={4} />);
    await waitFor(() => expect(svc.listSupplierArticleSources).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
