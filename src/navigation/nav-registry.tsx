import {
  Activity,
  Box,
  CalendarDays,
  LayoutGrid,
  Settings2,
  Shield,
  ClipboardCheck,
  FolderOpen,
  LayoutDashboard,
  Cog,
  Building2,
  Wrench,
  ClipboardList,
  Users,
  Package,
  CalendarClock,
  BarChart3,
  Archive,
  BookOpen,
  HelpCircle,
  LibraryBig,
  Calendar,
  Settings,
  GraduationCap,
  ShieldCheck,
  DollarSign,
  CheckSquare,
  FileUp,
  Lock,
} from "lucide-react";

import { AiMark } from "@/components/ai/AiMark";
import type { NavItem } from "@/components/layout/Sidebar";
import { P } from "@shared/rbac/permissions.generated";

export const defaultNavItems: NavItem[] = [
  // ── Core Operations ───────────────────────────────────────
  {
    key: "g-core",
    labelKey: "nav.groups.core",
    path: "#",
    icon: <LayoutGrid className="h-4 w-4" />,
    isGroupHeader: true,
  },
  {
    key: "dashboard",
    labelKey: "nav.dashboard",
    path: "/",
    icon: <LayoutDashboard className="h-4 w-4" />,
  },
  // Local AI assistants Dalil and Marko (ADR-006): shown only once a model is installed.
  {
    key: "assistant",
    labelKey: "nav.assistant",
    path: "/assistant",
    icon: <AiMark />,
    requiredPermission: P.IA_USE,
    aiAssistant: true,
  },
  {
    key: "equipment",
    labelKey: "nav.equipment",
    path: "/equipment",
    icon: <Cog className="h-4 w-4" />,
    requiredPermission: P.EQ_VIEW,
  },
  {
    key: "requests",
    labelKey: "nav.requests",
    path: "/requests",
    icon: <ClipboardList className="h-4 w-4" />,
    requiredPermission: P.DI_VIEW,
  },
  {
    key: "work-orders",
    labelKey: "nav.workOrders",
    path: "/work-orders",
    icon: <Wrench className="h-4 w-4" />,
    requiredPermission: P.OT_VIEW,
  },

  // ── Planning ──────────────────────────────────────────────
  {
    key: "g-planning",
    labelKey: "nav.groups.planning",
    path: "#",
    icon: <CalendarDays className="h-4 w-4" />,
    isGroupHeader: true,
  },
  {
    key: "planning",
    labelKey: "nav.planning",
    path: "/planning",
    icon: <Calendar className="h-4 w-4" />,
    requiredPermission: P.PLAN_VIEW,
  },
  {
    key: "pm",
    labelKey: "nav.pm",
    path: "/pm",
    icon: <CalendarClock className="h-4 w-4" />,
    requiredPermission: P.PM_VIEW,
  },

  // ── Compliance ────────────────────────────────────────────
  {
    key: "g-compliance",
    labelKey: "nav.groups.compliance",
    path: "#",
    icon: <Shield className="h-4 w-4" />,
    isGroupHeader: true,
  },
  {
    key: "permits",
    labelKey: "nav.permits",
    path: "/permits",
    icon: <ShieldCheck className="h-4 w-4" />,
    requiredPermission: P.PTW_VIEW,
  },
  {
    // "Mes cadenas" (L4-18): a worker's own padlocks, with the narrow padlock right alone.
    key: "my-padlocks",
    labelKey: "nav.myPadlocks",
    path: "/my-padlocks",
    icon: <Lock className="h-4 w-4" />,
    requiredPermission: P.PTW_LOCK_OWN,
  },
  {
    key: "inspections",
    labelKey: "nav.inspections",
    path: "/inspections",
    icon: <CheckSquare className="h-4 w-4" />,
    requiredPermission: P.INS_VIEW,
  },
  {
    key: "training",
    labelKey: "nav.training",
    path: "/training",
    icon: <GraduationCap className="h-4 w-4" />,
    requiredPermission: P.TRN_VIEW,
  },

  // ── Inventory ─────────────────────────────────────────────
  {
    key: "g-inventory",
    labelKey: "nav.groups.inventory",
    path: "#",
    icon: <Box className="h-4 w-4" />,
    isGroupHeader: true,
  },
  {
    key: "inventory",
    labelKey: "nav.inventory",
    path: "/inventory",
    icon: <Package className="h-4 w-4" />,
    requiredPermission: P.INV_VIEW,
  },

  // ── Analytics & Reporting ─────────────────────────────────
  {
    key: "g-analytics",
    labelKey: "nav.groups.analytics",
    path: "#",
    icon: <BarChart3 className="h-4 w-4" />,
    isGroupHeader: true,
  },
  {
    key: "analytics",
    labelKey: "nav.analytics",
    path: "/analytics",
    icon: <BarChart3 className="h-4 w-4" />,
    requiredPermission: P.REP_VIEW,
  },
  {
    key: "budget",
    labelKey: "nav.budget",
    path: "/budget",
    icon: <DollarSign className="h-4 w-4" />,
    requiredPermission: P.FIN_VIEW,
  },

  // ── Reliability (RAMS): four lists, like every module ─────────
  {
    key: "g-rams",
    labelKey: "nav.groups.rams",
    path: "#",
    icon: <Activity className="h-4 w-4" />,
    isGroupHeader: true,
  },
  {
    key: "reliability",
    labelKey: "nav.ramsBadActors",
    path: "/reliability/bad-actors",
    icon: <BarChart3 className="h-4 w-4" />,
    requiredPermission: P.RAM_VIEW,
  },
  {
    key: "rams-studies",
    labelKey: "nav.ramsStudies",
    path: "/reliability/studies",
    icon: <FolderOpen className="h-4 w-4" />,
    requiredPermission: P.RAM_VIEW,
  },
  {
    key: "rams-decisions",
    labelKey: "nav.ramsDecisions",
    path: "/reliability/decisions",
    icon: <ClipboardCheck className="h-4 w-4" />,
    requiredPermission: P.RAM_VIEW,
  },
  {
    key: "rams-quality",
    labelKey: "nav.ramsQuality",
    path: "/reliability/data-quality",
    icon: <ShieldCheck className="h-4 w-4" />,
    requiredPermission: P.RAM_VIEW,
  },

  // ── Administration ────────────────────────────────────────
  {
    key: "g-admin",
    labelKey: "nav.groups.admin",
    path: "#",
    icon: <Settings2 className="h-4 w-4" />,
    isGroupHeader: true,
  },
  {
    key: "personnel",
    labelKey: "nav.personnel",
    path: "/personnel",
    icon: <Users className="h-4 w-4" />,
    requiredPermission: P.PER_VIEW,
  },
  {
    key: "admin",
    labelKey: "nav.users",
    path: "/admin",
    icon: <ShieldCheck className="h-4 w-4" />,
    // Route allows adm.users, adm.roles or adm.permissions (PermissionRoute anyOf): the entry
    // follows the same rule (the Permissions tab is reachable with adm.permissions alone).
    requiredPermission: P.ADM_USERS,
    alsoVisibleWith: [P.ADM_ROLES, P.ADM_PERMISSIONS],
  },
  {
    key: "org",
    labelKey: "nav.org",
    path: "/org",
    icon: <Building2 className="h-4 w-4" />,
    requiredPermission: P.ORG_VIEW,
  },
  {
    key: "lookups",
    labelKey: "nav.lookups",
    path: "/lookups",
    icon: <BookOpen className="h-4 w-4" />,
    requiredPermission: P.REF_VIEW,
  },
  {
    key: "imports",
    labelKey: "nav.imports",
    path: "/imports",
    icon: <FileUp className="h-4 w-4" />,
    requiredPermission: P.ORG_MANAGE,
    // Each import type names its own right (cost centres: fin.budget; crews and skills: per.manage;
    // certificates: trn.certify); the page lists only those.
    alsoVisibleWith: [P.FIN_BUDGET, P.PER_MANAGE, P.TRN_CERTIFY],
  },
  {
    key: "documentation",
    labelKey: "nav.documentation",
    path: "/documentation",
    icon: <LibraryBig className="h-4 w-4" />,
    requiredPermission: P.DOC_VIEW,
  },
  {
    key: "archive",
    labelKey: "nav.archive",
    path: "/archive",
    icon: <Archive className="h-4 w-4" />,
    requiredPermission: P.ARC_VIEW,
  },
  {
    key: "settings",
    labelKey: "nav.settings",
    path: "/settings",
    icon: <Settings className="h-4 w-4" />,
  },
  // In-app user guide: open to every signed-in user (no right needed).
  {
    key: "help",
    labelKey: "nav.help",
    path: "/help",
    icon: <HelpCircle className="h-4 w-4" />,
  },
];

/** Flat route list for React Router (excludes group headers) */
export const appRoutes = defaultNavItems.filter((i) => !i.isGroupHeader);
