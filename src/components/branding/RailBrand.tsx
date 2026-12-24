import { type CSSProperties, useState } from "react";
import { useTranslation } from "react-i18next";

import { logoWhite } from "@/assets/logo";
import { cn } from "@/lib/utils";
import type { CompanyLogo, LogoPicture } from "@/services/company-logo-service";

/** Room for the logo in the open menu (264 wide, 21 at each side) and in the folded one (84). */
const OPEN = { width: 222, height: 40 };
const FOLDED = { width: 42, height: 42 };
/** Longer names take two smaller lines. */
const SHORT_NAME = 12;
/** Least room a name needs beside the logo (the gap between them included). */
const NAME_ROOM = 83;
/** A logo lower than this in the folded menu cannot be read: the initial replaces it. */
const MIN_HEIGHT = 14;

interface Box {
  /** Drawn height of the whole picture. */
  height: number;
  /** Visible width (the icon alone when folded). */
  width: number;
}

/** The logo's proportions are always kept: it fills the room by its height or by its width. */
export function railLogoBox(picture: LogoPicture, expanded: boolean): Box {
  const room = expanded ? OPEN : FOLDED;
  const shown = !expanded && picture.markWidth ? picture.markWidth : picture.width;
  const height = Math.min(room.height, (room.width * picture.height) / shown);
  return { height, width: (shown * height) / picture.height };
}

/** The picture the menu shows; null: the company's name alone. */
export function railPicture(logo: CompanyLogo): LogoPicture | null {
  if (logo.menuStyle === "name") return null;
  return logo.menuStyle === "white" ? logo.white : logo;
}

/** A name can stand beside the logo: a very long one leaves it no place. */
export function hasNameRoom(logo: CompanyLogo): boolean {
  const picture = railPicture(logo);
  return picture !== null && railLogoBox(picture, true).width <= OPEN.width - NAME_ROOM;
}

interface RailBrandProps {
  logo: CompanyLogo | null | undefined;
  companyName: string | null;
  expanded: boolean;
  /** Place of the name in the labels' fade when the folded menu opens. */
  fadeStyle?: CSSProperties;
}

/**
 * Top of the side menu: the company's own logo, or Maintafox's when none is set or none can be
 * shown. A logo that is only an icon has the company's name beside it.
 */
export function RailBrand({ logo, companyName, expanded, fadeStyle }: RailBrandProps) {
  const { t } = useTranslation("shell");
  /** A picture the screen could not draw. */
  const [broken, setBroken] = useState<string | null>(null);

  const picture = logo ? railPicture(logo) : null;
  const usable = picture !== null && picture.dataUrl !== broken;
  const nameAlone = !usable && logo?.menuStyle === "name" && companyName !== null;

  if (!logo || (!usable && !nameAlone)) {
    return (
      <div className="flex h-f34 shrink-0 select-none items-center gap-f13 whitespace-nowrap pl-f21">
        {logo === undefined ? null : (
          <>
            <img
              src={logoWhite}
              alt=""
              aria-hidden
              decoding="async"
              className="size-f34 shrink-0 object-contain"
            />
            <span className="mf-rail-fade text-title font-bold tracking-tight" style={fadeStyle}>
              Maintafox
            </span>
          </>
        )}
      </div>
    );
  }

  const box = usable ? railLogoBox(picture, expanded) : null;
  const initial = !expanded && companyName && (!box || box.height < MIN_HEIGHT);
  const name = nameAlone || (logo.showName && hasNameRoom(logo)) ? companyName : null;
  const short = (name?.length ?? 0) <= SHORT_NAME;
  const move =
    "transition-[width,height] duration-[450ms] ease-spring motion-reduce:transition-none";
  return (
    <div
      data-testid="rail-company-logo"
      className="flex h-f55 shrink-0 select-none items-center gap-f13 pl-f21 pr-f21"
    >
      {initial ? (
        <span
          className="flex size-[42px] shrink-0 items-center justify-center text-2xl font-bold"
          title={companyName}
        >
          <span aria-hidden>{companyName.charAt(0).toLocaleUpperCase()}</span>
          <span className="sr-only">{companyName}</span>
        </span>
      ) : box && usable ? (
        // The clip hides the rest of a long logo while the menu is folded.
        <span
          className={cn("block shrink-0 overflow-hidden", move)}
          style={{ width: box.width, height: box.height }}
        >
          <img
            src={picture.dataUrl}
            alt={name ? "" : (companyName ?? t("sidebar.companyLogo"))}
            draggable={false}
            decoding="async"
            onError={() => setBroken(picture.dataUrl)}
            className={cn("block max-w-none", move)}
            style={{ height: box.height, width: (picture.width * box.height) / picture.height }}
          />
        </span>
      ) : null}
      {name && !(initial && nameAlone) ? (
        <span
          className={cn(
            "mf-rail-fade min-w-0",
            short
              ? "truncate text-title font-bold tracking-tight"
              : "line-clamp-2 text-base font-semibold leading-tight",
          )}
          title={expanded ? name : undefined}
          style={fadeStyle}
        >
          {name}
        </span>
      ) : null}
    </div>
  );
}
