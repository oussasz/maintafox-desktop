/**
 * The company's logo: one picture stored in the plant settings (`company.logo`), so every PC of the
 * company has it. Shown in the side menu and offered to the printed documents.
 */
import { z } from "zod";

import { invoke } from "@/lib/ipc-invoke";

const StoredCompanyLogoSchema = z.object({
  png_base64: z.string().min(1),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  mark_width: z.number().int().positive().nullable(),
  show_name: z.boolean(),
  white_plate: z.boolean(),
});

export interface CompanyLogo {
  /** Ready for an `<img>`: `data:image/png;base64,...`. */
  dataUrl: string;
  width: number;
  height: number;
  /** Width of the icon at the left of a long logo (picture pixels): all the folded menu shows. */
  markWidth: number | null;
  /** Side menu: the company name is written beside the logo. */
  showName: boolean;
  /** Side menu: the logo stands on a white plate. */
  whitePlate: boolean;
}

const PNG_PREFIX = "data:image/png;base64,";

/** The company's logo, or null when none is set. Any signed-in person. */
export async function getCompanyLogo(): Promise<CompanyLogo | null> {
  const raw = await invoke<unknown>("get_company_logo", undefined, { notifyOnError: false });
  if (raw == null) return null;
  const stored = StoredCompanyLogoSchema.parse(raw);
  return {
    dataUrl: `${PNG_PREFIX}${stored.png_base64}`,
    width: stored.width,
    height: stored.height,
    markWidth: stored.mark_width,
    showName: stored.show_name,
    whitePlate: stored.white_plate,
  };
}

/** Set, replace or (null) remove the company's logo. Requires `adm.settings`. */
export async function setCompanyLogo(logo: CompanyLogo | null): Promise<void> {
  await invoke<void>(
    "set_company_logo",
    {
      logo:
        logo === null
          ? null
          : {
              png_base64: logo.dataUrl.slice(PNG_PREFIX.length),
              mark_width: logo.markWidth,
              show_name: logo.showName,
              white_plate: logo.whitePlate,
            },
    },
    { notifyOnError: false },
  );
}
