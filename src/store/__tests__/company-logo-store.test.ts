import { beforeEach, describe, expect, it, vi } from "vitest";

const service = vi.hoisted(() => ({ getCompanyLogo: vi.fn() }));
vi.mock("@/services/company-logo-service", () => service);
const licence = vi.hoisted(() => ({ getActivationLicenseMetadata: vi.fn() }));
vi.mock("@/services/product-license-service", () => licence);

import { useCompanyLogoStore } from "@/store/company-logo-store";

const LOGO = { dataUrl: "data:image/png;base64,AAAA", width: 10, height: 10, menuStyle: "white" };
const state = () => useCompanyLogoStore.getState();

beforeEach(() => {
  vi.resetAllMocks();
  licence.getActivationLicenseMetadata.mockResolvedValue({ company_display_name: " Nordalys " });
  useCompanyLogoStore.setState({ logo: undefined, companyName: null });
});

describe("company logo store", () => {
  it("reads the logo and the company's name, then follows a removal made on another PC", async () => {
    service.getCompanyLogo.mockResolvedValueOnce(LOGO).mockResolvedValueOnce(null);
    await state().refresh();
    expect(state()).toMatchObject({ logo: LOGO, companyName: "Nordalys" });
    await state().refresh();
    expect(state().logo).toBeNull();
  });

  it("keeps the logo shown when a later read fails, and none when the first one does", async () => {
    service.getCompanyLogo.mockRejectedValueOnce(new Error("busy"));
    await state().refresh();
    expect(state().logo).toBeNull();
    service.getCompanyLogo.mockResolvedValueOnce(LOGO).mockRejectedValueOnce(new Error("busy"));
    await state().refresh();
    await state().refresh();
    expect(state().logo).toEqual(LOGO);
  });

  it("takes the name of a renewed licence, and keeps it when the licence cannot be read", async () => {
    await state().loadCompanyName();
    licence.getActivationLicenseMetadata.mockResolvedValueOnce({ company_display_name: "Mavéo" });
    await state().loadCompanyName();
    expect(state().companyName).toBe("Mavéo");
    licence.getActivationLicenseMetadata.mockRejectedValueOnce(new Error("busy"));
    await state().loadCompanyName();
    expect(state().companyName).toBe("Mavéo");
  });
});
