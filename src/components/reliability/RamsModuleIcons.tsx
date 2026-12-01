/** Icons of the RAMS sub-modules (side menu, launcher, sub-module header). */
import {
  Database,
  GitBranch,
  LineChart,
  ListChecks,
  type LucideIcon,
  Network,
  Search,
} from "lucide-react";

import type { RamsMethod } from "@/components/reliability/rams-nav";

export const RAMS_MODULE_ICON: Record<RamsMethod, LucideIcon> = {
  weibull: LineChart,
  fmeca: ListChecks,
  rcm: GitBranch,
  system: Network,
  ishikawa: Search,
};

export const RAMS_DATA_ICON: LucideIcon = Database;
