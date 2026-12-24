import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { RailBrand, railLogoBox } from "@/components/branding/RailBrand";
import type { CompanyLogo } from "@/services/company-logo-service";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const LONG: CompanyLogo = {
  dataUrl: "data:image/png;base64,AAAA",
  width: 600,
  height: 150,
  markWidth: 150,
  showName: false,
  whitePlate: false,
};
const ICON: CompanyLogo = { ...LONG, width: 240, height: 240, markWidth: null, showName: true };

describe("RailBrand", () => {
  it("shows Maintafox when the company has no logo, and nothing before it is known", () => {
    const { rerender } = render(<RailBrand logo={null} companyName={null} expanded />);
    expect(screen.getByText("Maintafox")).toBeInTheDocument();
    rerender(<RailBrand logo={undefined} companyName={null} expanded />);
    expect(screen.queryByText("Maintafox")).not.toBeInTheDocument();
  });

  it("shows a long logo alone, named for screen readers", () => {
    render(<RailBrand logo={LONG} companyName="Nordalys" expanded />);
    expect(screen.getByRole("img", { name: "Nordalys" })).toHaveAttribute("src", LONG.dataUrl);
    expect(screen.queryByText("Nordalys")).not.toBeInTheDocument();
    expect(screen.queryByText("Maintafox")).not.toBeInTheDocument();
  });

  it("writes the company name beside an icon, and nothing when the licence gives no name", () => {
    const { rerender } = render(<RailBrand logo={ICON} companyName="Mavéo" expanded />);
    expect(screen.getByText("Mavéo")).toBeInTheDocument();
    rerender(<RailBrand logo={ICON} companyName={null} expanded />);
    expect(screen.getByRole("img", { name: "sidebar.companyLogo" })).toBeInTheDocument();
  });

  it.each([
    ["long", LONG],
    ["very long", { ...LONG, width: 600, height: 60, markWidth: null }],
    ["icon", ICON],
    ["tall", { ...ICON, width: 80 }],
  ])("keeps a %s logo inside the menu, open and folded, with or without a plate", (_, logo) => {
    for (const whitePlate of [false, true]) {
      const open = railLogoBox({ ...logo, whitePlate }, true);
      const folded = railLogoBox({ ...logo, whitePlate }, false);
      const [padOpen, padFolded] = whitePlate ? [16, 10] : [0, 0];
      expect(open.width + padOpen).toBeLessThanOrEqual(222.01);
      expect(open.height).toBeLessThanOrEqual(40);
      expect(folded.width + padFolded).toBeLessThanOrEqual(42.01);
      expect(open.width / open.height).toBeCloseTo(logo.width / logo.height);
    }
  });
});
