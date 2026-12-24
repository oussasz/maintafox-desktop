import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const service = vi.hoisted(() => ({ getCompanyLogo: vi.fn(), setCompanyLogo: vi.fn() }));
vi.mock("@/services/company-logo-service", () => service);
const settings = vi.hoisted(() => ({ clearDocumentBrandingLogo: vi.fn() }));
vi.mock("@/services/settings-service", () => settings);
const licence = vi.hoisted(() => ({ getActivationLicenseMetadata: vi.fn() }));
vi.mock("@/services/product-license-service", () => licence);
const image = vi.hoisted(() => ({ prepareCompanyLogo: vi.fn(), prepareMenuLogo: vi.fn() }));
vi.mock("@/lib/company-logo-image", async (original) => ({
  ...(await original<typeof LogoImage>()),
  ...image,
}));

import { CompanyLogoSettingsPanel } from "@/components/settings/CompanyLogoSettingsPanel";
import { CompanyLogoError } from "@/lib/company-logo-image";
import type * as LogoImage from "@/lib/company-logo-image";
import { useCompanyLogoStore } from "@/store/company-logo-store";

const WHITE = { dataUrl: "data:image/png;base64,BBBB", width: 600, height: 150, markWidth: 150 };
const LOGO = {
  dataUrl: "data:image/png;base64,AAAA",
  width: 600,
  height: 150,
  markWidth: 150,
  showName: false,
  menuStyle: "white",
  white: WHITE,
};
const file = new File(["x"], "logo.png", { type: "image/png" });
const onToast = vi.fn();

async function open(stored: unknown, name: string | null = "Nordalys") {
  service.getCompanyLogo.mockResolvedValue(stored);
  licence.getActivationLicenseMetadata.mockResolvedValue({ company_display_name: name });
  render(<CompanyLogoSettingsPanel onToast={onToast} />);
  await waitFor(() => expect(useCompanyLogoStore.getState().logo).toEqual(stored));
}
const pick = (label: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { files: [file] } });
const button = (name: string) => screen.getByRole("button", { name });

beforeEach(() => {
  vi.resetAllMocks();
  service.setCompanyLogo.mockResolvedValue(undefined);
  useCompanyLogoStore.setState({ logo: undefined, companyName: null });
});

describe("CompanyLogoSettingsPanel", () => {
  it("shows the result before saving, and saves the look chosen", async () => {
    await open(null);
    image.prepareCompanyLogo.mockResolvedValue(LOGO);
    pick("companyLogo.choose");
    expect(await screen.findByRole("img", { name: "Nordalys" })).toHaveAttribute(
      "src",
      WHITE.dataUrl,
    );
    expect(service.setCompanyLogo).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("radio", { name: "companyLogo.style.original" }));
    expect(screen.getByRole("img", { name: "Nordalys" })).toHaveAttribute("src", LOGO.dataUrl);
    fireEvent.click(button("companyLogo.save"));
    await waitFor(() =>
      expect(service.setCompanyLogo).toHaveBeenCalledWith({ ...LOGO, menuStyle: "original" }),
    );
  });

  it("gives back what is stored on cancel", async () => {
    await open(LOGO);
    fireEvent.click(await screen.findByRole("radio", { name: "companyLogo.style.name" }));
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    fireEvent.click(button("companyLogo.cancel"));
    expect(screen.getByRole("img")).toHaveAttribute("src", WHITE.dataUrl);
    expect(service.setCompanyLogo).not.toHaveBeenCalled();
  });

  it("says when no clean white version exists, and takes the administrator's own", async () => {
    await open(null);
    image.prepareCompanyLogo.mockResolvedValue({ ...LOGO, menuStyle: "name", white: null });
    pick("companyLogo.choose");
    expect(await screen.findByText("companyLogo.noWhite")).toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: "companyLogo.style.white" })).toBeNull();

    image.prepareMenuLogo.mockRejectedValueOnce(new CompanyLogoError("notWhite"));
    pick("companyLogo.ownWhite");
    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith(
        expect.objectContaining({ description: "companyLogo.refused.notWhite" }),
      ),
    );

    image.prepareMenuLogo.mockResolvedValueOnce(WHITE);
    pick("companyLogo.ownWhite");
    expect(await screen.findByRole("img")).toHaveAttribute("src", WHITE.dataUrl);
    fireEvent.click(button("companyLogo.save"));
    await waitFor(() => expect(service.setCompanyLogo).toHaveBeenCalledWith(LOGO));
    expect(settings.clearDocumentBrandingLogo).not.toHaveBeenCalled();
  });

  it("does not save a name the licence does not give", async () => {
    await open(null, null);
    image.prepareCompanyLogo.mockResolvedValue({ ...LOGO, menuStyle: "name", white: null });
    pick("companyLogo.choose");
    expect(await screen.findByText("companyLogo.noWhiteNoName")).toBeInTheDocument();
    expect(button("companyLogo.save")).toBeDisabled();
  });

  it("removes the logo after a confirmation", async () => {
    await open(LOGO);
    fireEvent.click(await screen.findByRole("button", { name: "companyLogo.remove" }));
    expect(service.setCompanyLogo).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getAllByRole("button", { name: "companyLogo.remove" }).at(-1) as Element,
    );
    await waitFor(() => expect(service.setCompanyLogo).toHaveBeenCalledWith(null));
    // The document logo of an earlier version goes with it.
    expect(settings.clearDocumentBrandingLogo).toHaveBeenCalledOnce();
  });

  it("changes nothing when the old document logo cannot be removed", async () => {
    settings.clearDocumentBrandingLogo.mockRejectedValue(new Error("refused"));
    await open(LOGO);
    fireEvent.click(await screen.findByRole("button", { name: "companyLogo.remove" }));
    fireEvent.click(
      screen.getAllByRole("button", { name: "companyLogo.remove" }).at(-1) as Element,
    );
    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith(expect.objectContaining({ variant: "destructive" })),
    );
    expect(service.setCompanyLogo).not.toHaveBeenCalled();
  });
});
