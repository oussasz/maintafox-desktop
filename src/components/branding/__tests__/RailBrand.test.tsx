import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { RailBrand, hasNameRoom, railLogoBox } from "@/components/branding/RailBrand";
import type { CompanyLogo } from "@/services/company-logo-service";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const LONG: CompanyLogo = {
  dataUrl: "data:image/png;base64,AAAA",
  width: 600,
  height: 150,
  markWidth: 150,
  showName: false,
  menuStyle: "original",
  white: null,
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
  ])("keeps a %s logo inside the menu, open and folded", (_, logo) => {
    const open = railLogoBox(logo, true);
    const folded = railLogoBox(logo, false);
    expect(open.width).toBeLessThanOrEqual(222.01);
    expect(open.height).toBeLessThanOrEqual(40);
    expect(folded.width).toBeLessThanOrEqual(42.01);
    expect(open.width / open.height).toBeCloseTo(logo.width / logo.height);
  });

  it("shows the white version when asked, and the name alone in its place", () => {
    const white = { dataUrl: "data:image/png;base64,BBBB", width: 300, height: 100, markWidth: 90 };
    const { rerender } = render(
      <RailBrand logo={{ ...LONG, menuStyle: "white", white }} companyName="Nordalys" expanded />,
    );
    expect(screen.getByRole("img", { name: "Nordalys" })).toHaveAttribute("src", white.dataUrl);
    const alone: CompanyLogo = { ...LONG, menuStyle: "name" };
    rerender(<RailBrand logo={alone} companyName="Nordalys" expanded />);
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getByText("Nordalys")).toBeInTheDocument();
    rerender(<RailBrand logo={alone} companyName="Nordalys" expanded={false} />);
    expect(screen.getByText("N")).toBeInTheDocument();
    rerender(<RailBrand logo={alone} companyName={null} expanded />);
    expect(screen.getByText("Maintafox")).toBeInTheDocument();
  });

  it("goes back to Maintafox when the picture cannot be drawn", () => {
    render(<RailBrand logo={LONG} companyName="Nordalys" expanded />);
    fireEvent.error(screen.getByRole("img"));
    expect(screen.getByText("Maintafox")).toBeInTheDocument();
  });

  it("writes the initial when a very long logo would be too small in the folded menu", () => {
    const flat = { ...LONG, height: 60, markWidth: null, showName: true };
    render(<RailBrand logo={flat} companyName="Nordalys" expanded={false} />);
    expect(screen.getByText("N")).toBeInTheDocument();
    expect(hasNameRoom(flat)).toBe(false);
    expect(hasNameRoom(ICON)).toBe(true);
  });
});
