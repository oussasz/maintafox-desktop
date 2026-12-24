/**
 * The guided tours, one per screen: what each stop points at. The texts live in the `guidance`
 * namespace (`tours.<tour>.<stop>.title|body`). Visibility is NOT redefined here: a tour belongs to
 * an entry of the navigation registry, so it exists exactly for who sees that entry in the menu
 * (same right, same licence). A stop whose target is not on screen (right, licence, empty list,
 * narrow window) is left out by itself.
 */
import { canSeeNavItem, type NavItem } from "@/components/layout/Sidebar";
import { isModuleCapabilityAllowed } from "@/lib/module-capability";

export interface GuidedTourDefinition {
  id: string;
  /** Entry of `defaultNavItems` whose screen this tour explains. */
  navKey: string;
  /** In order; each names a `data-guide` mark on the screen. */
  stops: readonly string[];
}

/** The mark a screen puts on what a stop explains. */
export const GUIDE_ATTRIBUTE = "data-guide";

/** Id of the entry for the screen at `pathname`; record pages and sub-pages have no tour. */
export function tourForPath(
  tours: readonly GuidedTourDefinition[],
  items: readonly NavItem[],
  pathname: string,
): GuidedTourDefinition | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return (
    tours.find((tour) => items.find((item) => item.key === tour.navKey)?.path === path) ?? null
  );
}

export function canSeeTour(
  tour: GuidedTourDefinition,
  items: readonly NavItem[],
  can: Parameters<typeof canSeeNavItem>[1],
  capabilityMap: Parameters<typeof isModuleCapabilityAllowed>[0],
): boolean {
  const item = items.find((i) => i.key === tour.navKey);
  return (
    item !== undefined &&
    canSeeNavItem(item, can) &&
    isModuleCapabilityAllowed(capabilityMap, item.requiredPermission)
  );
}

/** What a stop points at, when it is really on screen; null otherwise. */
export function findStopTarget(stop: string): HTMLElement | null {
  for (const el of document.querySelectorAll<HTMLElement>(`[${GUIDE_ATTRIBUTE}="${stop}"]`)) {
    const box = el.getBoundingClientRect();
    if (box.width < 1 || box.height < 1) continue;
    if (el.closest("[hidden]")) continue;
    const style = window.getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0")
      continue;
    return el;
  }
  return null;
}
