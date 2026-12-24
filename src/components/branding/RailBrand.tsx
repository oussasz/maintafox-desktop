import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";

import { logoWhite } from "@/assets/logo";
import { cn } from "@/lib/utils";
import type { CompanyLogo } from "@/services/company-logo-service";

/** Room for the logo in the open menu (264 wide, 21 at each side) and in the folded one (84). */
const OPEN = { width: 222, height: 40 };
const FOLDED = { width: 42, height: 42 };
/** White plate: the space kept around the logo, taken from the same room. */
const PLATE = { x: 8, y: 5 };
/** Longer names take two smaller lines. */
const SHORT_NAME = 12;

interface Box {
  /** Drawn height of the whole picture. */
  height: number;
  /** Visible width (the icon alone when folded). */
  width: number;
}

/** The logo's proportions are always kept: it fills the room by its height or by its width. */
export function railLogoBox(logo: CompanyLogo, expanded: boolean): Box {
  const room = expanded ? OPEN : FOLDED;
  const pad = logo.whitePlate ? (expanded ? PLATE : { x: PLATE.y, y: PLATE.y }) : { x: 0, y: 0 };
  // The plate may stand a little taller than a bare logo, so the drawing keeps its size.
  const maxHeight = expanded && logo.whitePlate ? room.height - pad.y : room.height - 2 * pad.y;
  const shown = !expanded && logo.markWidth ? logo.markWidth : logo.width;
  const height = Math.min(maxHeight, ((room.width - 2 * pad.x) * logo.height) / shown);
  return { height, width: (shown * height) / logo.height };
}

interface RailBrandProps {
  logo: CompanyLogo | null | undefined;
  companyName: string | null;
  expanded: boolean;
  /** Place of the name in the labels' fade when the folded menu opens. */
  fadeStyle?: CSSProperties;
}

/**
 * Top of the side menu: the company's own logo, or Maintafox's when none is set. A logo that is
 * only an icon has the company's name beside it.
 */
export function RailBrand({ logo, companyName, expanded, fadeStyle }: RailBrandProps) {
  const { t } = useTranslation("shell");

  if (!logo) {
    return (
      <div className="flex h-f34 shrink-0 select-none items-center gap-f13 whitespace-nowrap pl-f21">
        {logo === null ? (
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
        ) : null}
      </div>
    );
  }

  const box = railLogoBox(logo, expanded);
  const pad = logo.whitePlate ? { x: expanded ? PLATE.x : PLATE.y, y: PLATE.y } : { x: 0, y: 0 };
  const name = logo.showName ? companyName : null;
  const short = (name?.length ?? 0) <= SHORT_NAME;
  const move =
    "transition-[width,height,padding] duration-[450ms] ease-spring motion-reduce:transition-none";
  return (
    <div
      data-testid="rail-company-logo"
      className="flex h-f55 shrink-0 select-none items-center gap-f13 pl-f21 pr-f21"
    >
      <span
        className={cn(
          "box-content flex shrink-0 items-center overflow-hidden",
          logo.whitePlate ? "rounded-tile bg-white" : "rounded-[5px]",
          move,
        )}
        style={{ width: box.width, height: box.height, padding: `${pad.y}px ${pad.x}px` }}
      >
        {/* The inner clip hides the rest of a long logo while the menu is folded. */}
        <span className={cn("block h-full overflow-hidden", move)} style={{ width: box.width }}>
          <img
            src={logo.dataUrl}
            alt={name ? "" : (companyName ?? t("sidebar.companyLogo"))}
            draggable={false}
            decoding="async"
            className={cn("block max-w-none", move)}
            style={{ height: box.height, width: (logo.width * box.height) / logo.height }}
          />
        </span>
      </span>
      {name ? (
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
