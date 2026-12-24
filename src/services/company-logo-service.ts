/**
 * The company's logo: one picture stored in the plant settings (`company.logo`), so every PC of the
 * company has it. Shown in the side menu and offered to the printed documents.
 */
import { z } from "zod";

import { invoke } from "@/lib/ipc-invoke";

const StoredPictureSchema = z.object({
  png_base64: z.string().min(1),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  mark_width: z.number().int().positive().nullable(),
});

const StoredCompanyLogoSchema = StoredPictureSchema.extend({
  show_name: z.boolean(),
  menu_style: z.enum(["original", "white", "name"]),
  white: StoredPictureSchema.nullable(),
});

export interface LogoPicture {
  /** Ready for an `<img>`: `data:image/png;base64,...`. */
  dataUrl: string;
  width: number;
  height: number;
  /** Width of the icon at the left of a long logo (picture pixels): all the folded menu shows. */
  markWidth: number | null;
}

/** Side menu: the logo's own colours, its white version, or the company's name alone. */
export type LogoMenuStyle = "original" | "white" | "name";

/** The picture itself is always the original colours: the one the printed documents use. */
export interface CompanyLogo extends LogoPicture {
  /** Side menu: the company name is written beside the logo. */
  showName: boolean;
  menuStyle: LogoMenuStyle;
  /** For the side menu; null when no clean one could be made and none was given. */
  white: LogoPicture | null;
}

const PNG_PREFIX = "data:image/png;base64,";

function fromStored(stored: z.infer<typeof StoredPictureSchema>): LogoPicture {
  return {
    dataUrl: `${PNG_PREFIX}${stored.png_base64}`,
    width: stored.width,
    height: stored.height,
    markWidth: stored.mark_width,
  };
}

function toStored(picture: LogoPicture) {
  return {
    png_base64: picture.dataUrl.slice(PNG_PREFIX.length),
    mark_width: picture.markWidth,
  };
}

/** The company's logo, or null when none is set. Any signed-in person. */
export async function getCompanyLogo(): Promise<CompanyLogo | null> {
  const raw = await invoke<unknown>("get_company_logo", undefined, { notifyOnError: false });
  if (raw == null) return null;
  const stored = StoredCompanyLogoSchema.parse(raw);
  return {
    ...fromStored(stored),
    showName: stored.show_name,
    menuStyle: stored.menu_style,
    white: stored.white && fromStored(stored.white),
  };
}

/** Set, replace or (null) remove the company's logo. Requires `adm.settings`. */
export async function setCompanyLogo(logo: CompanyLogo | null): Promise<void> {
  await invoke<void>(
    "set_company_logo",
    {
      logo: logo && {
        ...toStored(logo),
        show_name: logo.showName,
        menu_style: logo.menuStyle,
        white: logo.white && toStored(logo.white),
      },
    },
    { notifyOnError: false },
  );
}
