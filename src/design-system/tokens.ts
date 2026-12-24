/**
 * Maintafox design tokens — Tailwind class strings.
 *
 * Source of truth for layout/spacing: **DI (Requests)** and **OT (WorkOrders)** module pages.
 * Colors resolve via `globals.css` / `tailwind.config.ts` (surface-*, text-*, primary, status-*).
 *
 * Use with `cn()` from `@/lib/utils`. Do not duplicate one-off hex/rgba in feature pages;
 * extend this file or theme tokens instead.
 */

/** Full-height module shell (DI, OT, Settings, Admin, …) */
export const mfLayout = {
  moduleRoot: "flex h-full flex-col min-h-0",
  /**
   * Top toolbar strip — matches DI/OT page header. Wraps: on a narrow window the
   * actions drop to a second row instead of squeezing the title word by word.
   */
  moduleHeader:
    "flex flex-wrap items-center justify-between gap-x-f13 gap-y-f8 px-f21 py-f13 border-b border-surface-border",
  /** Right cluster — primary/outline buttons, view toggles, refresh (DI/OT pattern) */
  moduleHeaderActions: "flex min-w-0 flex-wrap items-center justify-end gap-f8",
  /** Optional secondary strip — search / filters */
  moduleFilterBar: "flex flex-wrap items-center gap-f8 px-f21 py-f8 border-b border-surface-border",
  /**
   * A row of KPI tiles that never leaves a hole: up to four per row, and the tiles of a shorter
   * last row grow to the full width (13 px gap; each basis is a quarter less ¾ of the 3 gaps).
   */
  tileRow: "flex flex-wrap gap-f13 [&>*]:min-w-[13rem] [&>*]:grow [&>*]:basis-[calc(25%-0.625rem)]",
  moduleWorkspace: "flex flex-1 min-h-0",
  moduleWorkspaceInner: "flex flex-col w-full min-h-0 overflow-auto",
  /** Default gutter inside workspace (matches DI list view `p-f13`) */
  moduleWorkspaceBody: "p-f13",
  /** Horizontal split layouts (e.g. asset registry) below header */
  moduleWorkspaceSplit: "flex min-h-0 flex-1 overflow-hidden",
  /** Scrollable content below header (Settings, Admin tabs body, …) */
  moduleContent: "flex flex-1 flex-col gap-f21 overflow-auto p-f21 min-h-0",
  moduleTitleRow: "flex shrink-0 items-center gap-f13",
  /** Never wraps: the module name stays on one line at any window width. */
  moduleTitle: "whitespace-nowrap text-title font-semibold text-text-primary tracking-tight",
  /** Icon in module header (ClipboardList, Wrench, …) */
  moduleHeaderIcon: "h-f21 w-f21 shrink-0 text-text-muted",
  /** Segmented view control (list / kanban / …) */
  viewToggleGroup:
    "flex h-f34 items-center rounded-control border border-surface-border p-f3 gap-f3 bg-surface-1/80",
  /** Fills the 34 px group (3 px padding); icon + visible name (L6-13) */
  viewToggleButton:
    "inline-flex h-full min-w-f34 items-center justify-center gap-f8 rounded-control px-f8 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
  /** Icon-only toolbar button (filter toggle, refresh): 34 × 34 circle, icon 21 */
  toolbarIconButton: "h-f34 w-f34 p-0 [&_svg]:size-f21",
  /** Primary header action (create): 34 px high */
  primaryAction: "h-f34 gap-f8 px-f13",
  /** Count badge next to the module title */
  moduleCount: "font-mono tabular-nums",
} as const;

/**
 * Side drawer opened from the top bar (messaging). It sits beside the page while the page keeps at
 * least `pageMinPx`; below that it lies over the page from the end edge (shadow, no dimmed
 * background, the page stays usable).
 */
export const mfSideDrawer = {
  widthPx: 420,
  pageMinPx: 900,
  /** Classes of the drawer while it lies over the page (its parent is the positioned room). */
  /** z-20: under the top bar (z-30, its menus hang over the page), the menu rail and dialogs. */
  overlay: "absolute inset-y-0 end-0 z-20 shadow-floating",
} as const;

/** Elevated panels — matches DI/OT cards and Settings sections (`border-surface-border`, `shadow-panel`). */
export const mfCard = {
  panel: "rounded-card border border-surface-border bg-surface-1 p-f13 shadow-panel",
  panelMuted: "rounded-card border border-surface-border bg-surface-2/80 p-f13 shadow-card",
  insetCanvas: "rounded-card border border-surface-border bg-surface-0 min-h-[280px] shadow-inner",
} as const;

/**
 * Guided flows (imports, new study): one panel holding the numbered steps, the step's title and
 * body, and its actions. Canonical renderer: `src/components/ui/wizard-stepper.tsx`.
 */
export const mfWizard = {
  panel: "overflow-hidden rounded-card border border-surface-border bg-surface-1 shadow-panel",
  steps:
    "flex shrink-0 items-center gap-f8 overflow-x-auto border-b border-surface-border bg-surface-1 px-f21 py-f8",
  header: "space-y-f5 px-f21 pt-f21",
  title: "flex items-center gap-f8 text-title font-semibold tracking-tight text-text-primary",
  description: "text-sm text-text-secondary",
  body: "space-y-f13 px-f21 py-f13",
  footer:
    "flex flex-wrap items-center gap-f8 border-t border-surface-border bg-surface-0 px-f21 py-f13",
} as const;

/** Standalone auth / activation surfaces (login, lock, license gate, …) */
export const mfAuth = {
  /**
   * Page canvas. `mf-auth` (styles/auth.css) pins the light brand palette for these screens only;
   * The root/body are `overflow: hidden`, so the shell is itself the scroll container: viewport
   * height + `overflow-y-auto`. Centring uses flexible spacers (before/after) instead of
   * `justify-center`, so short content is centred and tall content starts at the top and scrolls.
   */
  shell:
    "mf-auth mf-auth-backdrop flex h-[100dvh] w-full flex-col items-center overflow-y-auto px-f13 py-f34 sm:px-f21 before:flex-1 before:content-[''] after:flex-1 after:content-[''] [&>*]:shrink-0",
  /**
   * Sign-in, activation, first administrator, password change: the Windows window IS the screen.
   * One flat surface (no inner card, border, shadow or backdrop margin): brand band edge to edge
   * under the title bar, then the form and the footer. Scrolls only when the window is too short.
   */
  windowShell:
    "mf-auth flex h-[100dvh] w-full flex-col overflow-y-auto bg-surface-1 [&>*]:shrink-0",
  /** Lock screen — same canvas as auth, no card */
  lockShell:
    "mf-auth mf-auth-backdrop flex h-[100dvh] w-full flex-col items-center overflow-y-auto px-f13 py-f34 sm:px-f21 before:flex-1 before:content-[''] after:flex-1 after:content-[''] [&>*]:shrink-0",
  /** Full-screen recovery / startup screens (no card): same scroll + centring behaviour. */
  startupShell:
    "flex h-[100dvh] w-full flex-col items-center gap-f13 overflow-y-auto bg-surface-0 px-f34 py-f34 text-center before:flex-1 before:content-[''] after:flex-1 after:content-[''] [&>*]:shrink-0",
  /** Primary login card: compact, white, subtle border and restrained shadow. */
  card: "w-full max-w-[400px] rounded-card border border-surface-border bg-surface-1 p-f21 shadow-[var(--mfa-shadow-card)] motion-safe:animate-in motion-safe:fade-in motion-safe:duration-200 sm:p-f34",
  cardCompact:
    "w-full max-w-[480px] rounded-card border border-surface-border bg-surface-1 p-f21 shadow-[var(--mfa-shadow-card)] motion-safe:animate-in motion-safe:fade-in motion-safe:duration-200 sm:p-f34",
  cardBrandSeparator: "mb-f21 flex justify-center",
  /** Navy header band of the installer-style card (logo + product name in white). */
  cardBrandBand: "flex items-center justify-center bg-[var(--mfa-navy)] px-f21 py-f13",
  title: "text-title font-semibold tracking-tight text-text-primary",
  subtitle: "mt-f5 text-sm leading-relaxed text-text-secondary",
  linkPrimary:
    "rounded-chip text-sm font-medium text-[var(--mfa-blue)] underline-offset-4 transition-colors hover:text-[var(--mfa-blue-dark)] hover:underline disabled:opacity-50",
  /** Primary action: logo orange with navy text (6.7:1). One per screen. */
  buttonPrimary:
    "inline-flex h-f34 w-full items-center justify-center gap-f8 rounded-control bg-[var(--mfa-orange)] px-f13 text-[15px] font-semibold text-[var(--mfa-navy)] shadow-card transition-colors hover:bg-[var(--mfa-orange-dark)] active:translate-y-px disabled:cursor-not-allowed disabled:opacity-50",
  /** Secondary action: white with brand-blue outline. */
  buttonSecondary:
    "inline-flex h-f34 w-full items-center justify-center gap-f8 rounded-control border border-[var(--mfa-blue)] bg-white px-f13 text-[15px] font-semibold text-[var(--mfa-blue)] transition-colors hover:bg-[var(--mfa-blue-tint)] disabled:cursor-not-allowed disabled:opacity-50",
  /** Tertiary action: text only. */
  buttonGhost:
    "inline-flex h-f34 w-full items-center justify-center gap-f8 rounded-control px-f13 text-sm font-medium text-[var(--mfa-blue)] transition-colors hover:bg-[var(--mfa-blue-tint)] disabled:cursor-not-allowed disabled:opacity-50",
} as const;

/** Form controls aligned with shadcn `Input` + DI/OT filter bars */
export const mfInput = {
  filterSearch: "pl-f34 h-f34 text-sm",
  /**
   * Radix `SelectTrigger` of a filter bar: a gap between the value and its chevron, and the
   * chevron 8 px from the edge like the RAMS selects (`nativeSelect`), so a long value never
   * touches it.
   */
  filterSelect: "h-f34 gap-f8 pe-f8 text-sm",
  /** Auth-style fields (login) — use with `Input` or native `<input>` + cn() */
  authField:
    "h-f34 w-full rounded-control border border-[var(--mfa-border-strong)] bg-white pl-f34 pr-f13 text-[15px] text-text-primary placeholder:text-text-muted transition-[border-color,box-shadow] focus:border-[var(--mfa-blue)] focus:outline-none focus:ring-[3px] focus:ring-[var(--mfa-blue)]/20 disabled:cursor-not-allowed disabled:bg-surface-2 disabled:opacity-70 aria-[invalid=true]:border-[var(--mfa-danger)]",
  authFieldWithTrailing:
    "h-f34 w-full rounded-control border border-[var(--mfa-border-strong)] bg-white pl-f34 pr-f34 text-[15px] text-text-primary placeholder:text-text-muted transition-[border-color,box-shadow] focus:border-[var(--mfa-blue)] focus:outline-none focus:ring-[3px] focus:ring-[var(--mfa-blue)]/20 disabled:cursor-not-allowed disabled:bg-surface-2 disabled:opacity-70 aria-[invalid=true]:border-[var(--mfa-danger)]",
  authLabel: "mb-f5 block text-sm font-medium text-text-primary",
  /**
   * A native `<select>` that stays in a form (long or dynamic option lists): same height, border,
   * surface and focus ring as the design-system `Select` trigger.
   */
  /*
   * `@tailwindcss/forms` pads a select by 8 px top and bottom and 40 px on the right for its
   * chevron: inside 34 px that leaves the text too little room, so it sits low and is clipped.
   * `py-0` centres the line; `pr-f34` keeps the chevron (8 px from the edge) clear of the text,
   * which ends in an ellipsis when the option is too long.
   */
  nativeSelect:
    "h-f34 w-full truncate rounded-control border border-surface-border bg-surface-0 py-0 pl-f13 pr-f34 text-sm text-text-primary shadow-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60",
} as const;

/**
 * Alert surfaces for authentication screens (scoped to `.mf-auth`): orange for attention,
 * red for errors, blue for information. Each is paired with an icon and `role` at the call site.
 */
export const mfAuthAlert = {
  info: "rounded-tile border border-[var(--mfa-border)] bg-[var(--mfa-blue-tint)] px-f13 py-f13 text-sm text-text-primary",
  warning:
    "rounded-tile border border-[var(--mfa-orange-border)] bg-[var(--mfa-orange-tint)] px-f13 py-f13 text-sm text-text-primary",
  danger:
    "rounded-tile border border-[#f3b8b3] bg-[var(--mfa-danger-tint)] px-f13 py-f13 text-sm text-text-primary",
  success:
    "rounded-tile border border-[#b5e0c4] bg-[var(--mfa-success-tint)] px-f13 py-f13 text-sm text-text-primary",
} as const;

/** Alert / callout surfaces (login errors, license meta, …) */
export const mfAlert = {
  info: "rounded-tile border border-primary/20 bg-primary-bg/90 px-f13 py-f13 text-sm text-text-primary",
  warning:
    "rounded-tile border border-status-warning/35 bg-status-warning/10 px-f13 py-f13 text-sm text-text-warning",
  danger:
    "rounded-tile border border-status-danger/30 bg-status-danger/10 px-f13 py-f13 text-sm text-text-danger",
  success:
    "rounded-tile border border-status-success/30 bg-status-success/10 px-f13 py-f13 text-sm text-text-success",
} as const;

/**
 * Modal / dialog — applied in `components/ui/dialog.tsx` so all Radix dialogs
 * match DI/OT detail dialogs (cinematic overlay + premium card).
 */
export const mfModal = {
  /** Base overlay only; Radix `data-[state=*]` fade classes are applied in `dialog.tsx`. */
  overlay: "fixed inset-0 z-50 bg-[rgb(6,10,18)]/78 backdrop-blur-[3px]",
  content:
    "gap-f13 border border-surface-border bg-surface-1 p-f21 text-text-primary shadow-panel duration-200 sm:rounded-card",
} as const;

/**
 * Create / Edit entity form dialogs — official Maintafox Enterprise Dialog Standard.
 * See docs/UX_ENTITY_FORM_DIALOG_PATTERN.md. Prefer `EntityFormDialog` over one-off shells.
 */
export const mfEntityForm = {
  dialog: "flex max-h-[90vh] w-full max-w-2xl flex-col gap-0 overflow-hidden p-0 sm:rounded-card",
  dialogWide:
    "flex max-h-[90vh] w-full max-w-3xl flex-col gap-0 overflow-hidden p-0 sm:rounded-card",
  header: "shrink-0 space-y-f5 px-f21 pb-f13 pt-f21 text-left",
  title: "text-title font-semibold tracking-tight text-text-primary",
  description: "text-sm text-text-muted",
  body: "min-h-0 flex-1 space-y-f21 overflow-y-auto px-f21 py-f8",
  footer:
    "flex shrink-0 flex-col-reverse gap-f8 border-t border-surface-border bg-surface-0 px-f21 py-f13 sm:flex-row sm:justify-end sm:gap-f8 sm:space-x-0",
  section: "space-y-f13",
  sectionTitle: "text-sm font-semibold text-text-primary",
  sectionDescription: "text-xs text-text-muted",
  fieldGroup: "space-y-f13 rounded-tile border border-surface-border/60 bg-surface-2/40 p-f13",
  fieldGroupTitle: "text-sm font-semibold text-text-secondary",
  divider: "border-t border-surface-border",
  hint: "rounded-tile border border-status-warning/30 bg-status-warning/10 px-f13 py-f8 text-sm text-status-warning",
  hintInfo:
    "rounded-tile border border-primary/20 bg-primary-bg/80 px-f13 py-f8 text-sm text-text-primary",
  collapsibleTrigger:
    "flex w-full items-center justify-between rounded-tile border border-surface-border bg-surface-2/50 px-f13 py-f8 text-left text-sm font-semibold text-text-primary hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
  mediaDropzone:
    "flex min-h-[120px] cursor-pointer flex-col items-center justify-center gap-f8 rounded-tile border border-dashed border-surface-border bg-surface-2/40 px-f13 py-f21 text-center text-sm text-text-muted transition-colors hover:border-primary/40 hover:bg-surface-2/70",
  mediaGrid: "grid grid-cols-3 gap-f8 sm:grid-cols-4",
  mediaTile:
    "group relative aspect-square overflow-hidden rounded-tile border border-surface-border bg-surface-2",
} as const;

/**
 * Identification / QR label dialogs — official Maintafox enterprise label modal.
 * See docs/UX_IDENTIFICATION_DIALOG_PATTERN.md. Prefer `IdentificationLabelDialog`.
 * Export/print: docs/UX_EXPORT_SYSTEM.md.
 */
export const mfIdentification = {
  dialog:
    "flex max-h-[90vh] w-full max-w-md flex-col gap-0 overflow-hidden p-0 sm:max-w-lg sm:rounded-card",
  header: "shrink-0 space-y-f5 px-f21 pb-f13 pt-f21 text-center",
  title: "text-title font-semibold tracking-tight text-text-primary",
  description: "text-sm text-text-muted",
  body: "min-h-0 flex-1 overflow-y-auto px-f21 py-f13",
  footer:
    "flex shrink-0 flex-col-reverse gap-f8 border-t border-surface-border bg-surface-0 px-f21 py-f13 sm:flex-row sm:justify-end sm:gap-f8 sm:space-x-0",
  labelStack: "flex flex-col items-center text-center space-y-f13",
  logoRow: "flex flex-col items-center gap-f5",
  /** QR sits directly on the dialog surface — no card / border / shadow. */
  qrSize:
    "mx-auto flex h-[min(72vw,280px)] w-[min(72vw,280px)] items-center justify-center [&_svg]:h-full [&_svg]:w-full",
  primaryCode: "font-mono text-sm font-bold tracking-tight text-text-primary",
  entityName: "text-sm text-text-primary",
  metaRow: "text-xs text-text-muted",
  barcodeSlot: "hidden min-h-[48px] w-full data-[enabled=true]:block",
} as const;

/**
 * Shared export footer actions — use with `ExportActions`.
 * @see docs/UX_EXPORT_SYSTEM.md
 */
export const mfExport = {
  actions: "flex w-full flex-col-reverse gap-f8 sm:flex-row sm:justify-end sm:gap-f8 sm:space-x-0",
} as const;

/** Table / list rows — prefer with DataTable; fallback for plain lists */
export { mfTone, type Tone } from "./tone";

export const mfTable = {
  rowHover: "transition-colors duration-fast hover:bg-surface-3/80",
  header: "bg-surface-2 text-xs font-semibold uppercase tracking-wide text-text-secondary",
} as const;

/**
 * Compact high-density metric grid (ISA-101 / industrial HMI).
 * Grey-scale for normal; status color only on exception values.
 * Canonical renderer: `src/components/metrics/CompactMetricGrid.tsx`.
 */
export const mfMetric = {
  panel: "overflow-hidden rounded-tile border border-surface-border bg-surface-1",
  header:
    "flex items-baseline justify-between gap-f13 border-b border-surface-border bg-surface-2/40 px-f13 py-f5",
  title: "font-mono text-xs font-semibold uppercase tracking-[0.14em] text-text-muted",
  hint: "min-w-0 truncate text-xs text-text-muted",
  /** Hairline cell grid — ISA-101 density, not card gutters. */
  grid: "grid gap-px bg-surface-border",
  cell: "flex min-h-[3.25rem] flex-col justify-center gap-f3 bg-surface-1 px-f13 py-f8 text-start",
  cellInteractive:
    "transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
  label: "text-xs font-medium uppercase tracking-wide text-text-muted",
  value: "font-mono text-sm font-semibold tabular-nums leading-none text-text-primary",
  valueMuted: "font-mono text-sm font-semibold tabular-nums leading-none text-text-muted",
  delta: "font-mono text-xs tabular-nums text-text-muted",
  chartBody: "p-f13",
  strip: "flex flex-wrap gap-px bg-surface-border",
  stripCell:
    "flex min-h-[3.25rem] min-w-[8.5rem] flex-1 items-center justify-between gap-f8 bg-surface-1 px-f8 py-f5 text-start",
  barTrack: "flex h-f8 w-full overflow-hidden rounded-chip bg-surface-2",
  barSegDanger: "h-full bg-status-danger",
  barSegWarn: "h-full bg-status-warning",
  barSegOk: "h-full bg-status-success",
  barSegNeutral: "h-full bg-surface-3",
  chipWarn:
    "ms-f5 inline-block rounded-chip border border-status-warning/40 px-f5 font-mono text-[9px] uppercase leading-4 text-text-warning",
  chipDanger:
    "ms-f5 inline-block rounded-chip border border-status-danger/40 px-f5 font-mono text-[9px] uppercase leading-4 text-text-danger",
} as const;

/**
 * Visual metric card — flat glass KPI unit with value, trend chip, and typed micro-viz.
 * Canonical renderer: `src/components/metrics/VisualMetricCard.tsx`.
 */
export const mfVisualMetric = {
  card: "relative overflow-hidden rounded-card border border-surface-border bg-surface-1/80 text-left backdrop-blur-md transition-colors hover:bg-surface-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
  cardStatic:
    "relative overflow-hidden rounded-card border border-surface-border bg-surface-1/80 backdrop-blur-md",
  body: "flex flex-row items-start justify-between gap-f13 px-f13 py-f13",
  data: "min-w-0 flex-1",
  dataWithViz: "min-w-0 flex-1 basis-[48%]",
  title: "text-xs font-medium uppercase tracking-[0.12em] text-text-muted",
  context: "mt-f3 text-xs leading-snug text-text-secondary",
  valueRow: "mt-f5 flex min-w-0 flex-wrap items-baseline gap-x-f8 gap-y-f3",
  value: "font-mono text-figure font-semibold tabular-nums leading-none text-text-primary",
  unit: "font-mono text-sm font-medium text-text-muted",
  badge:
    "inline-flex shrink-0 items-center rounded-control px-f5 py-f3 font-mono text-xs font-medium tabular-nums text-text-secondary",
  badgeUp: "bg-status-success/10 text-status-success",
  badgeDown: "bg-status-danger/10 text-status-danger",
  /** Compact card (narrow strips): title, value with its figure beside it, context under. */
  bodyCompact: "flex flex-1 flex-col gap-f8 px-f8 py-f13",
  titleCompact: "text-sm font-semibold text-text-primary",
  valueLineCompact: "mt-auto flex min-h-f55 min-w-0 flex-wrap items-center justify-between gap-x-f8",
  vizWrapCompact: "ml-auto flex h-f55 w-[5.5rem] shrink-0 items-center justify-end",
  vizWrap:
    "flex h-[3.25rem] min-h-[3.25rem] min-w-[7rem] flex-1 basis-[48%] items-center justify-center self-stretch",
  viz: "h-full w-full min-h-[3.25rem]",
  /** Accent text color for title + micro-viz currentColor */
  accentTone: {
    /* Lighter blue on dark surfaces (5.7:1 on surface-1): #0049ac on navy is 1.8:1. */
    default: "text-primary dark:text-blue-400",
    brand: "text-primary dark:text-blue-400",
    amber: "text-status-warning",
    danger: "text-status-danger",
    teal: "text-teal-600 dark:text-teal-400",
  },
  accentDot: {
    default: "bg-primary",
    brand: "bg-primary",
    amber: "bg-status-warning",
    danger: "bg-status-danger",
    teal: "bg-teal-500",
  },
} as const;

/**
 * Buttons — mirrors `components/ui/button.tsx` (`buttonVariants`).
 * Prefer `<Button variant="…" />`; use these strings with `cn()` for native `<button>` when needed.
 */
export const mfButton = {
  base: "mf-btn inline-flex items-center justify-center gap-f8 whitespace-nowrap rounded-control text-sm font-medium ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50",
  primary: "mf-btn-lift bg-primary text-primary-foreground hover:bg-primary-dark hover:shadow-card",
  secondary:
    "mf-btn-lift bg-secondary text-secondary-foreground hover:bg-secondary/80 hover:shadow-card",
  destructive:
    "mf-btn-lift bg-destructive text-destructive-foreground hover:bg-destructive/90 hover:shadow-card",
  outline:
    "mf-btn-lift border border-input bg-background hover:bg-accent hover:text-accent-foreground hover:shadow-card",
  ghost: "hover:bg-accent hover:text-accent-foreground",
  /** `text-tone-info-fg`: the primary blue in light, a lighter blue that stays readable in dark. */
  link: "text-tone-info-fg underline-offset-4 hover:underline",
  /** One control height (34) on the Fibonacci scale; icons beside a label are 13. */
  sizeDefault: "h-f34 px-f13 [&_svg]:size-f13 [&_svg]:shrink-0",
  sizeSm: "h-f34 px-f13 [&_svg]:size-f13 [&_svg]:shrink-0",
  sizeLg: "h-f34 px-f21 [&_svg]:size-f13 [&_svg]:shrink-0",
  /** Icon-only control: 34 × 34, icon 21. */
  sizeIcon: "size-f34 p-0 [&_svg]:size-f21 [&_svg]:shrink-0",
  /** Compact icon-only control (21 circle, icon 13), only in dense rows like `sizeCompact`. */
  sizeIconCompact: "size-f21 p-0 [&_svg]:size-f13 [&_svg]:shrink-0",
  /** Compact (21), only where a full control does not fit (dense rows). */
  sizeCompact: "h-f21 gap-f5 rounded-chip px-f8 text-xs [&_svg]:size-f13 [&_svg]:shrink-0",
} as const;

/** Compact chips / overflow — replaces raw `gray-*` fallbacks */
export const mfChip = {
  neutral: "border border-surface-border bg-surface-3/70 text-text-secondary",
  neutralStrong: "border border-surface-border bg-surface-3 text-text-primary",
  fullAccess: "border border-accent/40 bg-accent/15 text-accent font-semibold",
} as const;

/**
 * Permission catalog domain chips — theme-friendly borders + tints (no slate/gray/zinc defaults).
 * Keys align with RBAC domain prefixes used in admin panels.
 */
export const mfPermissionDomainChip: Record<string, string> = {
  eq: "border border-orange-500/35 bg-orange-500/10 text-orange-800 dark:text-orange-200",
  di: "border border-blue-500/35 bg-blue-500/10 text-blue-800 dark:text-blue-200",
  ot: "border border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200",
  org: "border border-pink-500/35 bg-pink-500/10 text-pink-800 dark:text-pink-200",
  per: "border border-cyan-500/35 bg-cyan-500/10 text-cyan-800 dark:text-cyan-200",
  ref: "border border-surface-border bg-surface-3/70 text-text-secondary",
  inv: "border border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200",
  pm: "border border-violet-500/35 bg-violet-500/10 text-violet-800 dark:text-violet-200",
  ram: "border border-teal-500/35 bg-teal-500/10 text-teal-800 dark:text-teal-200",
  rep: "border border-indigo-500/35 bg-indigo-500/10 text-indigo-800 dark:text-indigo-200",
  arc: "border border-surface-border bg-surface-2/90 text-text-secondary",
  doc: "border border-lime-500/35 bg-lime-500/10 text-lime-800 dark:text-lime-200",
  plan: "border border-sky-500/35 bg-sky-500/10 text-sky-800 dark:text-sky-200",
  log: "border border-surface-border bg-surface-3/70 text-text-secondary",
  trn: "border border-fuchsia-500/35 bg-fuchsia-500/10 text-fuchsia-800 dark:text-fuchsia-200",
  iot: "border border-rose-500/35 bg-rose-500/10 text-rose-800 dark:text-rose-200",
  erp: "border border-yellow-500/35 bg-yellow-500/10 text-yellow-800 dark:text-yellow-200",
  ptw: "border border-red-500/35 bg-red-500/10 text-red-800 dark:text-red-200",
  fin: "border border-green-500/35 bg-green-500/10 text-green-800 dark:text-green-200",
  ins: "border border-purple-500/35 bg-purple-500/10 text-purple-800 dark:text-purple-200",
  cfg: "border border-surface-border bg-surface-3/70 text-text-secondary",
  adm: "border border-red-500/40 bg-red-500/10 text-red-800 dark:text-red-200",
  cst: "border border-surface-border bg-surface-3/70 text-text-secondary",
};

/**
 * Shared Kanban board — used by `components/kanban/KanbanBoard.tsx` only.
 * One design language for every status-lane board in the app.
 */
export const mfKanban = {
  root: "relative flex h-full flex-col",
  scroller: "flex flex-1 gap-f13 overflow-x-auto p-f5 pb-f8",
  column:
    "flex min-w-[220px] max-w-[260px] flex-1 flex-col rounded-tile border border-surface-border bg-surface-0",
  columnDragOver: "ring-2 ring-primary ring-offset-1",
  /** White bar with a tone dot — the lane's status colour, same tone as the list chip. */
  columnHeader:
    "flex items-center justify-between gap-f8 rounded-t-tile border-b border-surface-border bg-surface-1 px-f13 py-f8 text-text-primary",
  columnHeaderLabel: "flex min-w-0 items-center gap-f8",
  columnTitle: "truncate text-xs font-semibold",
  columnDot: "h-f8 w-f8 shrink-0 rounded-full",
  countBadge: "shrink-0 border-0 bg-surface-2 px-f5 py-0 text-xs text-text-secondary",
  columnBody: "min-h-[120px] flex-1 space-y-f8 overflow-y-auto p-f8",
  columnEmpty: "py-f13 text-center text-xs text-text-muted",
  loadMore: "border-t p-f8",
  loadMoreButton: "w-full gap-f5 text-xs",
  card: "group cursor-pointer overflow-hidden rounded-tile border border-surface-border bg-surface-1 shadow-card transition-shadow hover:shadow-floating focus:outline-none focus-visible:ring-2 focus-visible:ring-ring",
  cardSelected: "ring-2 ring-primary",
  cardDisabled: "pointer-events-none opacity-50",
  cardDraggable: "cursor-grab active:cursor-grabbing",
  accentBar: "h-f5 w-full",
  cardBody: "space-y-f5 px-f13 pb-f13 pt-f8",
  cardHeader: "flex items-center gap-f5",
  cardCode: "truncate font-mono text-xs text-muted-foreground",
  cardTitle: "text-xs font-medium leading-tight line-clamp-2",
  cardSubtitle: "truncate text-xs text-muted-foreground",
  cardDescription: "text-xs leading-snug text-muted-foreground line-clamp-2",
  cardMeta: "flex items-center justify-between gap-f8 pt-f3 text-xs text-muted-foreground",
  metaItem: "flex min-w-0 items-center gap-f3",
  metaIcon: "h-f13 w-f13 shrink-0",
  metaLabel: "truncate",
  badgeRow: "flex flex-wrap items-center gap-f5",
  linkBadge: "h-f21 px-f5 py-0 text-xs",
  cardActions: "flex flex-wrap items-center gap-f5 pt-f5",
  cardActionButton: "h-f34 gap-f5 px-f8 text-xs",
  cardActionIcon: "h-f13 w-f13 shrink-0",
  boardEmpty: "py-f34 text-center text-sm text-muted-foreground",
} as const;

/**
 * Shared vertical timeline — used by `components/timeline/Timeline.tsx` only.
 * One design language for every chronological rail in the app.
 */
export const mfTimeline = {
  root: "space-y-f13",
  list: "relative space-y-0",
  item: "relative flex gap-f13 last:pb-0",
  connector: "absolute left-f13 top-f34 h-full w-px bg-surface-border",
  marker:
    "z-10 flex shrink-0 items-center justify-center rounded-control border-2 transition-colors",
  icon: "[&_svg]:h-f13 [&_svg]:w-f13",
  content: "rounded-tile transition-colors hover:bg-surface-2/40",
  title: "text-sm font-medium text-text-primary",
  subtitle: "text-sm text-text-secondary",
  description: "text-sm text-muted-foreground",
  meta: "mt-f5 flex flex-wrap items-center gap-x-f8 gap-y-f3 text-xs text-muted-foreground",
  badge: "h-f21 px-f5 text-xs font-normal",
  groupHeader: "text-xs font-semibold uppercase tracking-wide text-text-muted",
  olderNotice:
    "flex flex-wrap items-center justify-between gap-f8 rounded-tile border border-tone-info-border bg-tone-info-bg px-f13 py-f8 text-xs text-tone-info-fg",
} as const;

/** Recharts / export — use CSS vars in SVG where supported; PNG needs resolved hex */
export const mfChart = {
  /** Dark canvas / PNG export (matches default `--surface-0`) */
  exportPngBackground: "#0f172a",
  axisTickFill: "var(--text-secondary)",
  tooltipBg: "var(--surface-1)",
  tooltipBorder: "var(--surface-border)",
  barFill: "var(--color-accent)",
  gridStroke: "rgba(148, 163, 184, 0.25)",
} as const;
