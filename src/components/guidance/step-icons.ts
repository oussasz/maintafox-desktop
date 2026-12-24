import {
  ClipboardCheck,
  Cog,
  Factory,
  HardHat,
  type LucideIcon,
  Users,
  Wrench,
} from "lucide-react";

import type { FirstStepId } from "./first-steps";

export const STEP_ICONS: Record<FirstStepId, LucideIcon> = {
  site: Factory,
  machine: Cog,
  team: Users,
  technician: HardHat,
  order: Wrench,
  close_order: ClipboardCheck,
};
