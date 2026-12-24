import { create } from "zustand";

import { type CompanyLogo, getCompanyLogo } from "@/services/company-logo-service";
import { getActivationLicenseMetadata } from "@/services/product-license-service";

interface CompanyLogoStore {
  /** `undefined` until first read: the menu keeps the place empty instead of flashing our logo. */
  logo: CompanyLogo | null | undefined;
  /** The company's name, from the licence; null when the licence gives none. */
  companyName: string | null;
  refresh: () => Promise<void>;
  loadCompanyName: () => Promise<void>;
}

function same(a: CompanyLogo | null | undefined, b: CompanyLogo | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export const useCompanyLogoStore = create<CompanyLogoStore>()((set, get) => ({
  logo: undefined,
  companyName: null,
  refresh: async () => {
    try {
      const logo = await getCompanyLogo();
      if (logo) await get().loadCompanyName();
      if (!same(get().logo, logo)) set({ logo });
    } catch {
      // Unreadable now: what is shown stays, and the Maintafox logo at first start.
      if (get().logo === undefined) set({ logo: null });
    }
  },
  loadCompanyName: async () => {
    const licence = await getActivationLicenseMetadata({ notifyOnError: false }).catch(() => null);
    const companyName = licence?.company_display_name?.trim() || null;
    // Read again each time: a licence renewed meanwhile may carry another name.
    if (companyName !== null && companyName !== get().companyName) set({ companyName });
  },
}));
