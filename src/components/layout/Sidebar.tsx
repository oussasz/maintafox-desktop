import { ChevronRight, ChevronsLeft, Loader2 } from "lucide-react";
import {
  type CSSProperties,
  type FocusEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { Link, type Location, useLocation, useNavigate } from "react-router-dom";

import { AI_SETTINGS_PATH, aiRailState } from "@/components/ai/ai-rail";
import { RailBrand } from "@/components/branding/RailBrand";
import { useSidebarFolded } from "@/components/layout/use-sidebar-folded";
import { mfTone } from "@/design-system/tone";
import { useModuleCapabilities } from "@/hooks/use-module-capabilities";
import { usePermissions } from "@/hooks/use-permissions";
import { isModuleCapabilityAllowed } from "@/lib/module-capability";
import { cn } from "@/lib/utils";
import { followAiEngineState, useAiStore } from "@/store/ai-store";
import { useAppStore } from "@/store/app-store";
import { useCompanyLogoStore } from "@/store/company-logo-store";
import { P, type PermissionName } from "@shared/rbac/permissions.generated";

export interface NavItem {
  key: string;
  labelKey: string;
  path: string;
  icon: ReactNode;
  groupKey?: string;
  isGroupHeader?: boolean;
  /** Active only on its own address, not on the addresses below it (a module launcher). */
  exact?: boolean;
  /**
   * Permission required to see this nav item. If undefined, always visible.
   * Sidebar only supports a single permission (no anyOf); use the primary
   * route permission and document OR cases at the call site.
   */
  requiredPermission?: PermissionName;
  /**
   * Alternative permissions that also open the route (route uses `anyOf`). The item is shown
   * when the user holds `requiredPermission` or any of these.
   */
  alsoVisibleWith?: PermissionName[];
  /**
   * The local AI assistant (ADR-006, optional): hidden until a model is installed on this PC;
   * shown greyed (leading to Settings › Assistant IA) to a person who may install it.
   */
  aiAssistant?: boolean;
}

/** Same rule as the route guard: the primary permission or any alternative opens the item. */
export function canSeeNavItem(item: NavItem, can: (p: PermissionName) => boolean): boolean {
  if (!item.requiredPermission) return true;
  return can(item.requiredPermission) || (item.alsoVisibleWith ?? []).some((p) => can(p));
}

/** Whether the menu entry matches the current address (same rule as the former menu). */
function isNavItemActive(item: NavItem, location: Location): boolean {
  if (item.path === "/") return location.pathname === "/";
  if (item.key === "documentation") return location.pathname.startsWith("/documentation");
  if (item.exact) return location.pathname === item.path;
  if (item.path.includes("?")) return `${location.pathname}${location.search}` === item.path;
  return location.pathname === item.path || location.pathname.startsWith(`${item.path}/`);
}

interface SidebarProps {
  items: NavItem[];
}

type Group = { header: NavItem | null; children: NavItem[] };

/** Menu groups the user opened or closed, kept on this computer (a display preference only). */
const OPEN_GROUPS_KEY = "maintafox.menu.openGroups";
const DEFAULT_OPEN_GROUPS: Record<string, boolean> = { "g-core": true };

function readOpenGroups(): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(OPEN_GROUPS_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, boolean>;
      }
    }
  } catch {
    // Storage unavailable or unreadable: the default layout is used.
  }
  return { ...DEFAULT_OPEN_GROUPS };
}

function writeOpenGroups(value: Record<string, boolean>): void {
  try {
    window.localStorage.setItem(OPEN_GROUPS_KEY, JSON.stringify(value));
  } catch {
    // Not kept: the menu still works.
  }
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** Top of `el` inside `container` (sum of offsets; transforms are ignored on purpose). */
function offsetWithin(el: HTMLElement, container: HTMLElement): number {
  let top = 0;
  let node: HTMLElement | null = el;
  while (node && node !== container) {
    top += node.offsetTop;
    node = node.offsetParent as HTMLElement | null;
  }
  return top;
}

/**
 * The cut-out tab that marks the active page. It follows its target on a spring and stretches
 * while it moves; `follow` keeps re-measuring for a few frames while a group opens or closes.
 * With reduced motion it jumps straight to its place.
 */
function useNotchSpring(listRef: RefObject<HTMLDivElement>, notchRef: RefObject<HTMLDivElement>) {
  const state = useRef({
    y: 0,
    v: 0,
    target: 0,
    h: 40,
    follow: 0,
    raf: 0,
    running: false,
    placed: false,
  });

  const measure = useCallback((): boolean => {
    const list = listRef.current;
    const notch = notchRef.current;
    if (!list || !notch) return false;
    const host = list.querySelector<HTMLElement>('[data-notch-host="true"]');
    if (!host) {
      notch.setAttribute("data-visible", "false");
      return false;
    }
    notch.setAttribute("data-visible", "true");
    state.current.target = offsetWithin(host, list);
    state.current.h = host.offsetHeight || 40;
    return true;
  }, [listRef, notchRef]);

  const paint = useCallback(
    (stretch: number) => {
      const notch = notchRef.current;
      if (!notch) return;
      const s = state.current;
      notch.style.transform = `translateY(${s.v > 0 ? s.y - stretch : s.y}px)`;
      notch.style.height = `${s.h + stretch}px`;
    },
    [notchRef],
  );

  const place = useCallback(() => {
    if (!measure()) return;
    const s = state.current;
    s.y = s.target;
    s.v = 0;
    s.placed = true;
    paint(0);
  }, [measure, paint]);

  const kick = useCallback(
    (follow = 0) => {
      const s = state.current;
      if (!s.placed || prefersReducedMotion()) {
        place();
        return;
      }
      s.follow = Math.max(s.follow, follow);
      if (!measure() || s.running) return;
      s.running = true;
      const step = () => {
        const dt = 1 / 60;
        const a = -420 * (s.y - s.target) - 30 * s.v;
        s.v += a * dt;
        s.y += s.v * dt;
        if (s.follow > 0) {
          s.follow -= 1;
          measure();
        }
        paint(Math.min(Math.abs(s.v) * 0.03, 18));
        if (Math.abs(s.v) < 0.05 && Math.abs(s.y - s.target) < 0.1 && s.follow <= 0) {
          s.y = s.target;
          s.v = 0;
          paint(0);
          s.running = false;
          return;
        }
        s.raf = window.requestAnimationFrame(step);
      };
      s.raf = window.requestAnimationFrame(step);
    },
    [measure, paint, place],
  );

  useEffect(() => {
    const s = state.current;
    return () => {
      window.cancelAnimationFrame(s.raf);
      s.running = false;
    };
  }, []);

  return { kick, place };
}

const focusRing =
  "focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent";

export function Sidebar({ items }: SidebarProps) {
  const { t } = useTranslation("shell");
  const folded = useSidebarFolded();
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const { can } = usePermissions();
  const { capabilityMap } = useModuleCapabilities();
  const location = useLocation();
  const navigate = useNavigate();
  const aiStatus = useAiStore((s) => s.status);
  const aiEngine = useAiStore((s) => s.engine);
  const refreshAi = useAiStore((s) => s.refresh);
  useEffect(() => {
    followAiEngineState();
    void refreshAi();
  }, [refreshAi]);
  // Read again after each sync: the logo may have been changed on another PC.
  const companyLogo = useCompanyLogoStore((s) => s.logo);
  const companyName = useCompanyLogoStore((s) => s.companyName);
  const refreshCompanyLogo = useCompanyLogoStore((s) => s.refresh);
  const lastSyncAt = useAppStore((s) => s.syncStatus.lastSyncAt);
  useEffect(() => {
    void refreshCompanyLogo();
  }, [refreshCompanyLogo, lastSyncAt]);
  const ai = aiRailState(aiStatus, aiEngine, can(P.IA_USE), can(P.IA_MANAGE));

  // The menu always changes page inside this window. A modifier click or a middle click on a link
  // would otherwise ask the webview for a new window; route it in place instead.
  const openInPlace = (e: MouseEvent<HTMLAnchorElement>, path: string) => {
    // `auxclick` also fires for the right button (context menu): only the middle button counts there.
    const wantsNewWindow =
      e.type === "auxclick" ? e.button === 1 : e.ctrlKey || e.shiftKey || e.metaKey || e.altKey;
    if (wantsNewWindow) {
      e.preventDefault();
      navigate(path);
    }
  };

  // Filter by RBAC + soft module capabilities, then group — hide empty groups
  const visibleItems = items.filter(
    (item) =>
      item.isGroupHeader ||
      (item.aiAssistant
        ? ai.visible
        : canSeeNavItem(item, can) &&
          isModuleCapabilityAllowed(capabilityMap, item.requiredPermission)),
  );

  const groups = visibleItems
    .reduce<Group[]>((acc, item) => {
      if (item.isGroupHeader) {
        acc.push({ header: item, children: [] });
      } else {
        const lastGroup = acc[acc.length - 1];
        if (lastGroup) {
          lastGroup.children.push(item);
        } else {
          acc.push({ header: null, children: [item] });
        }
      }
      return acc;
    }, [])
    .filter((group) => group.children.length > 0);

  const activeItem = groups
    .flatMap((g) => g.children)
    .find((item) => isNavItemActive(item, location));
  const activeGroupKey =
    groups.find((g) => activeItem && g.children.includes(activeItem))?.header?.key ?? null;

  // ── Groups: open / closed ───────────────────────────────────────────
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() => {
    const initial = readOpenGroups();
    // The active page's group is open from the first paint (no opening animation at start).
    return activeGroupKey ? { ...initial, [activeGroupKey]: true } : initial;
  });
  // Going to a page opens its group: the active page is never left inside a closed group.
  useEffect(() => {
    if (!activeGroupKey) return;
    setOpenGroups((prev) => (prev[activeGroupKey] ? prev : { ...prev, [activeGroupKey]: true }));
  }, [activeGroupKey, location.pathname]);
  const toggleGroup = (key: string) => {
    setOpenGroups((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      writeOpenGroups(next);
      return next;
    });
  };

  // ── Folded rail: hovering (or tabbing into) it opens it over the page ──
  const [peek, setPeek] = useState(false);
  const peekTimer = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!folded) setPeek(false);
  }, [folded]);
  useEffect(() => () => window.clearTimeout(peekTimer.current), []);
  const onRailEnter = () => {
    if (!folded) return;
    window.clearTimeout(peekTimer.current);
    peekTimer.current = window.setTimeout(() => setPeek(true), 90);
  };
  const onRailLeave = () => {
    window.clearTimeout(peekTimer.current);
    setPeek(false);
  };
  const onRailFocus = () => {
    if (folded) setPeek(true);
  };
  const onRailBlur = (e: FocusEvent<HTMLElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setPeek(false);
  };
  const expanded = !folded || peek;
  const floating = folded && peek;

  // ── Cut-out tab ──────────────────────────────────────────────────────
  const listRef = useRef<HTMLDivElement>(null);
  const notchRef = useRef<HTMLDivElement>(null);
  const { kick, place } = useNotchSpring(listRef, notchRef);
  const activeGroupOpen = activeGroupKey ? openGroups[activeGroupKey] === true : true;
  // The tab sits on the active page, or on its group's title while that group is closed.
  const hostKey = activeItem ? (activeGroupOpen ? activeItem.key : activeGroupKey) : null;
  const openSignature = groups
    .map((g) => (g.header && openGroups[g.header.key] ? "1" : "0"))
    .join("");

  useLayoutEffect(() => {
    place();
    if (typeof document !== "undefined" && document.fonts?.ready) {
      void document.fonts.ready.then(() => place());
    }
  }, [place]);
  useLayoutEffect(() => {
    kick();
  }, [hostKey, kick]);
  useEffect(() => {
    // Group heights and the rail width animate for ~450 ms: the tab follows them.
    kick(32);
  }, [openSignature, folded, peek, kick]);
  useEffect(() => {
    const list = listRef.current;
    if (!list || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => kick(0));
    ro.observe(list);
    return () => ro.disconnect();
  }, [kick]);

  // Labels fade in one after the other when the folded rail opens.
  let fadeIndex = 0;
  const fadeStyle = (): CSSProperties => ({ "--i": fadeIndex++ }) as CSSProperties;

  const renderItem = (item: NavItem, groupOpen: boolean, indexInGroup: number) => {
    const isActive = isNavItemActive(item, location);
    const label = t(item.labelKey as never);
    const greyed = item.aiAssistant === true && ai.greyed;
    const path = greyed ? AI_SETTINGS_PATH : item.path;
    const hint = greyed
      ? t("nav.assistantNotInstalled")
      : item.aiAssistant && ai.working
        ? `${label} — ${t("nav.assistantWorking")}`
        : label;
    return (
      <Link
        key={item.key}
        to={path}
        target="_self"
        onClick={(e) => openInPlace(e, path)}
        onAuxClick={(e) => openInPlace(e, path)}
        title={expanded && !greyed ? undefined : hint}
        aria-current={isActive ? "page" : undefined}
        data-notch-host={hostKey === item.key ? "true" : undefined}
        style={{ transitionDelay: groupOpen ? `${indexInGroup * 25}ms` : "0ms" }}
        className={cn(
          "group/it relative z-[1] mx-f13 my-px flex h-f34 w-[calc(100%-26px)] items-center gap-f13",
          "whitespace-nowrap rounded-control pl-f21 pr-f13 text-sm",
          "transition-[color,background-color,opacity,transform] duration-300 ease-spring",
          "motion-reduce:transition-none",
          focusRing,
          isActive
            ? "font-semibold text-text-primary"
            : "text-white/80 hover:bg-white/[0.07] hover:text-white",
          !groupOpen && "-translate-y-2 opacity-0",
          greyed && groupOpen && "opacity-50",
        )}
      >
        <span
          className={cn(
            "flex size-f21 shrink-0 items-center justify-center",
            "transition-transform duration-300 ease-spring group-hover/it:scale-110",
            "motion-reduce:transition-none motion-reduce:group-hover/it:scale-100",
            "[&>svg]:size-f21",
            isActive && "text-primary dark:text-primary-light",
            item.aiAssistant && ai.working && !expanded && "relative",
          )}
        >
          {item.icon}
          {item.aiAssistant && ai.working && !expanded ? (
            // Folded rail: the label and its spinner are hidden, so the icon carries it.
            <Loader2
              className={cn(
                "absolute -bottom-f3 -right-f3 !size-f8 animate-spin motion-reduce:animate-none",
                mfTone.progress.text,
              )}
              aria-hidden
              data-testid="ai-rail-working-folded"
            />
          ) : null}
        </span>
        <span className="mf-rail-fade truncate" style={fadeStyle()}>
          {label}
        </span>
        {item.aiAssistant && ai.working ? (
          <span
            className="mf-rail-fade ml-auto flex shrink-0"
            style={fadeStyle()}
            title={t("nav.assistantWorking")}
            data-testid="ai-rail-working"
          >
            <Loader2 className={cn("h-f13 w-f13 animate-spin", mfTone.progress.text)} aria-hidden />
            <span className="sr-only">{t("nav.assistantWorking")}</span>
          </span>
        ) : null}
      </Link>
    );
  };

  return (
    <div
      className={cn(
        // Above the top bar (z-30), so the folded rail opened on hover covers it; below the
        // page overlays (z-50), so a lightbox or an in-page dialog still covers the menu.
        "relative z-40 h-full shrink-0 transition-[width] duration-[450ms] ease-spring",
        "motion-reduce:transition-none",
        folded ? "w-rail-sm" : "w-rail",
      )}
      data-testid="app-rail"
    >
      <nav
        aria-label={t("sidebar.mainMenu")}
        data-rail-expanded={expanded ? "true" : "false"}
        data-guide="home-menu"
        onMouseEnter={onRailEnter}
        onMouseLeave={onRailLeave}
        onFocus={onRailFocus}
        onBlur={onRailBlur}
        onKeyDown={(e) => {
          if (e.key === "Escape" && floating) setPeek(false);
        }}
        className={cn(
          "absolute inset-y-0 left-0 flex flex-col overflow-hidden bg-frame pb-f13 pt-f21 text-white",
          "transition-[width,box-shadow,border-radius] duration-[450ms] ease-spring",
          "motion-reduce:transition-none",
          expanded ? "w-rail" : "w-rail-sm",
          floating && "rounded-r-frame shadow-[18px_0_50px_-10px_rgba(5,15,30,0.55)]",
        )}
      >
        <RailBrand
          logo={companyLogo}
          companyName={companyName}
          expanded={expanded}
          fadeStyle={fadeStyle()}
        />

        <div className="mf-rail-scroll relative mt-f13 min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
          <div ref={listRef} className="relative pb-f8">
            <div
              ref={notchRef}
              aria-hidden
              className="mf-rail-notch"
              data-floating={floating ? "true" : "false"}
            >
              <i />
            </div>
            {groups.map((group, gi) => {
              if (!group.header) {
                return (
                  <div key={`g-${gi}`} className="relative mt-f5">
                    {group.children.map((item, i) => renderItem(item, true, i))}
                  </div>
                );
              }
              const header = group.header;
              const open = openGroups[header.key] === true;
              const isHost = hostKey === header.key;
              const label = t(header.labelKey as never);
              const bodyId = `rail-group-${header.key}`;
              return (
                <div key={header.key} className="relative mt-f5">
                  <button
                    type="button"
                    onClick={() => toggleGroup(header.key)}
                    aria-expanded={open}
                    aria-controls={bodyId}
                    title={expanded ? undefined : label}
                    data-notch-host={isHost ? "true" : undefined}
                    className={cn(
                      "relative z-[1] mx-f13 flex h-f34 w-[calc(100%-26px)] items-center gap-f13",
                      "whitespace-nowrap rounded-control pl-f21 pr-f13 text-left text-xs font-semibold",
                      "tracking-[0.03em] transition-colors duration-200",
                      focusRing,
                      isHost ? "text-text-primary" : "text-white/50 hover:text-white",
                    )}
                  >
                    <span className="flex size-f21 shrink-0 items-center justify-center [&>svg]:size-f13">
                      {header.icon}
                    </span>
                    <span className="mf-rail-fade" style={fadeStyle()}>
                      {label}
                    </span>
                    <ChevronRight
                      aria-hidden
                      className={cn(
                        "mf-rail-fade ms-auto h-3.5 w-3.5 shrink-0",
                        "transition-transform duration-[400ms] ease-spring motion-reduce:transition-none",
                        open && "rotate-90",
                      )}
                    />
                  </button>
                  <div
                    id={bodyId}
                    className="grid transition-[grid-template-rows] duration-[450ms] ease-spring motion-reduce:transition-none"
                    style={{ gridTemplateRows: open ? "1fr" : "0fr" }}
                    // A closed group is out of the keyboard order and of the accessibility tree.
                    // React 18 passes `inert=""` through; React 19 needs `inert={true}` here.
                    {...(open ? {} : { inert: "" })}
                  >
                    <div className="overflow-hidden">
                      {group.children.map((item, i) => renderItem(item, open, i))}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="mx-f13 shrink-0 border-t border-white/[0.08] pt-f8">
          <button
            type="button"
            onClick={toggleSidebar}
            aria-label={folded ? t("sidebar.expand") : t("sidebar.collapse")}
            title={expanded ? undefined : t("sidebar.expand")}
            className={cn(
              "flex h-f34 w-full items-center gap-f13 whitespace-nowrap rounded-control pl-f21 pr-f13 text-sm",
              "text-white/55 transition-colors duration-200 hover:bg-white/[0.07] hover:text-white",
              focusRing,
            )}
          >
            <ChevronsLeft
              aria-hidden
              className={cn(
                "size-f21 shrink-0 transition-transform duration-[450ms] ease-spring",
                "motion-reduce:transition-none",
                folded && "rotate-180",
              )}
            />
            <span className="mf-rail-fade">
              {folded ? t("sidebar.expand") : t("sidebar.collapse")}
            </span>
          </button>
        </div>
      </nav>
    </div>
  );
}
