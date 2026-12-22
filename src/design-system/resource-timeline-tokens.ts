/**
 * ResourceTimeline semantic color map — SSOT for resource-vs-time views.
 * Adapters must use these tokens; do not invent one-off Tailwind hex in modules.
 * CSS custom properties live in resource-timeline.css (theme-aware).
 */

export type ResourceTimelineState =
  | "free"
  | "partial"
  | "blocked"
  | "critical"
  | "rest"
  | "shift"
  | "commitment"
  | "leave"
  | "medical"
  | "restriction"
  | "training";

/**
 * States of absence bars (legend for ResourceTimeline items). An absence is drawn by the
 * behaviour tag of its type in the plant's list (Données de référence), never by its code:
 * see `absenceTimelineState`.
 */
export const RESOURCE_TIMELINE_BLOCK_LEGEND_STATES = [
  "leave",
  "critical",
  "training",
  "blocked",
] as const satisfies ReadonlyArray<ResourceTimelineState>;

/** Horizon length presets (inclusive day counts). Single config — no magic numbers in UI. */
export const RESOURCE_TIMELINE_HORIZON_PRESETS = [7, 14, 28] as const;
export type ResourceTimelineHorizonPreset = (typeof RESOURCE_TIMELINE_HORIZON_PRESETS)[number];
export const RESOURCE_TIMELINE_DEFAULT_HORIZON_DAYS: ResourceTimelineHorizonPreset = 7;

/** Density — consumed by ResourceTimeline primitive (override via props when needed). */
export const RESOURCE_TIMELINE_SIDEBAR_WIDTH = 220;
/** Fits two-line sidebar cells (name + code) without clipping; must match canvas group row height. */
export const RESOURCE_TIMELINE_LINE_HEIGHT = 52;
export const RESOURCE_TIMELINE_ITEM_HEIGHT_RATIO = 0.7;
/** The two date rows above the canvas and its sideways scrollbar. */
export const RESOURCE_TIMELINE_HEADER_HEIGHT = 70;
/** Fallback when ResizeObserver has not measured yet (hidden tab / zero height). */
export const RESOURCE_TIMELINE_MIN_HEIGHT = 240;

/** CSS custom properties defined in resource-timeline.css */
export const RESOURCE_TIMELINE_STATE_VAR: Record<ResourceTimelineState, string> = {
  free: "var(--rt-state-free)",
  partial: "var(--rt-state-partial)",
  blocked: "var(--rt-state-blocked)",
  critical: "var(--rt-state-critical)",
  rest: "var(--rt-state-rest)",
  shift: "var(--rt-state-shift)",
  commitment: "var(--rt-state-commitment)",
  leave: "var(--rt-state-leave)",
  medical: "var(--rt-state-medical)",
  restriction: "var(--rt-state-restriction)",
  training: "var(--rt-state-training)",
};

export const RESOURCE_TIMELINE_STATE_BORDER_VAR: Record<ResourceTimelineState, string> = {
  free: "var(--rt-state-free-border)",
  partial: "var(--rt-state-partial-border)",
  blocked: "var(--rt-state-blocked-border)",
  critical: "var(--rt-state-critical-border)",
  rest: "var(--rt-state-rest-border)",
  shift: "var(--rt-state-shift-border)",
  commitment: "var(--rt-state-commitment-border)",
  leave: "var(--rt-state-leave-border)",
  medical: "var(--rt-state-medical-border)",
  restriction: "var(--rt-state-restriction-border)",
  training: "var(--rt-state-training-border)",
};

export const RESOURCE_TIMELINE_STATE_FG_VAR: Record<ResourceTimelineState, string> = {
  free: "var(--rt-state-free-fg)",
  partial: "var(--rt-state-partial-fg)",
  blocked: "var(--rt-state-blocked-fg)",
  critical: "var(--rt-state-critical-fg)",
  rest: "var(--rt-state-rest-fg)",
  shift: "var(--rt-state-shift-fg)",
  commitment: "var(--rt-state-commitment-fg)",
  leave: "var(--rt-state-leave-fg)",
  medical: "var(--rt-state-medical-fg)",
  restriction: "var(--rt-state-restriction-fg)",
  training: "var(--rt-state-training-fg)",
};

/** Tailwind utility classes for legends / heatmap cells (token-aligned, not arbitrary hex) */
export const RESOURCE_TIMELINE_STATE_CLASS: Record<ResourceTimelineState, string> = {
  free: "bg-[var(--rt-state-free)] text-[var(--rt-state-free-fg)] border-[var(--rt-state-free-border)]",
  partial:
    "bg-[var(--rt-state-partial)] text-[var(--rt-state-partial-fg)] border-[var(--rt-state-partial-border)]",
  blocked:
    "bg-[var(--rt-state-blocked)] text-[var(--rt-state-blocked-fg)] border-[var(--rt-state-blocked-border)]",
  critical:
    "bg-[var(--rt-state-critical)] text-[var(--rt-state-critical-fg)] border-[var(--rt-state-critical-border)]",
  rest: "bg-[var(--rt-state-rest)] text-[var(--rt-state-rest-fg)] border-[var(--rt-state-rest-border)]",
  shift:
    "bg-[var(--rt-state-shift)] text-[var(--rt-state-shift-fg)] border-[var(--rt-state-shift-border)]",
  commitment:
    "bg-[var(--rt-state-commitment)] text-[var(--rt-state-commitment-fg)] border-[var(--rt-state-commitment-border)]",
  leave:
    "bg-[var(--rt-state-leave)] text-[var(--rt-state-leave-fg)] border-[var(--rt-state-leave-border)]",
  medical:
    "bg-[var(--rt-state-medical)] text-[var(--rt-state-medical-fg)] border-[var(--rt-state-medical-border)]",
  restriction:
    "bg-[var(--rt-state-restriction)] text-[var(--rt-state-restriction-fg)] border-[var(--rt-state-restriction-border)]",
  training:
    "bg-[var(--rt-state-training)] text-[var(--rt-state-training-fg)] border-[var(--rt-state-training-border)]",
};

/**
 * Legend swatch of each state (a `background` for the chart legend): the series hue of the chart
 * system; warnings are a ring in the attention colour, apart from the solid conflict.
 */
export const RESOURCE_TIMELINE_STATE_SWATCH: Record<ResourceTimelineState, string> = {
  free: "var(--dv-good)",
  partial: "radial-gradient(circle, var(--rt-state-partial) 0 2px, var(--dv-hi) 2.5px)",
  blocked: "var(--text-muted)",
  critical: "var(--dv-hi)",
  rest: "var(--surface-3)",
  shift: "color-mix(in srgb, var(--dv-1) 45%, var(--surface-1))",
  commitment: "var(--dv-1)",
  leave: "var(--dv-4)",
  medical: "var(--dv-2)",
  restriction:
    "repeating-linear-gradient(135deg, var(--text-muted) 0 1.5px, var(--surface-2) 1.5px 3px)",
  training: "var(--dv-3)",
};

/** Item class suffix for CSS skin (mf-rt-item--{state}). */
export function resourceTimelineItemStateClass(state: ResourceTimelineState): string {
  return `mf-rt-item mf-rt-item--${state}`;
}

/**
 * Bar state of an absence from the behaviour tag of its type (`leave`, `critical`, `training`
 * in the plant's absence list) and the absence's own critical flag. A critical absence is always
 * drawn as critical; an absence whose type is unknown or untagged is drawn as a plain blocking
 * absence.
 */
export function absenceTimelineState(
  tag: string | null | undefined,
  isCritical: boolean,
): ResourceTimelineState {
  if (isCritical || tag === "critical") return "critical";
  if (tag === "leave") return "leave";
  if (tag === "training") return "training";
  return "blocked";
}
