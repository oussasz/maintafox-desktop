# Maintafox desktop design system

One look and one behaviour for every module, extracted from the **Work Orders (OT)** and
**Intervention Requests (DI)** screens, which the owner chose as the reference.

- Living reference (development builds): `/__dev/components` (`src/pages/dev/ComponentShowcase.tsx`).
- Detailed pattern notes kept as before: `UX_DETAIL_DIALOG_PATTERN.md`, `UX_ENTITY_FORM_DIALOG_PATTERN.md`,
  `UX_IDENTIFICATION_DIALOG_PATTERN.md`, `UX_EXPORT_SYSTEM.md`, `UI_COMPONENT_PATTERNS.md`.

## 1. Identity and tokens

| Role | Value | Where |
|---|---|---|
| Brand blue (primary actions, links, focus) | `#0049AC` | `primary` (Tailwind), `--color-primary` |
| Navy (text, sidebar) | `#0B1F3A` | `brand.navy`, `--text-primary` (light) |
| Logo orange (alerts, the one attention point of a screen) | `#F68714` | `accent`, `brand.orange` |
| Grounds | icy blue `#F3F6FB` / white | `surface-0` / `surface-1` (light theme) |

- Colours for surfaces and text come from CSS variables in `src/styles/globals.css` (light and dark).
  Brand colours are literal hex in `tailwind.config.ts` so opacity modifiers (`bg-primary/80`) work.
- Text contrast: `text-muted` is ≥ 4.5:1 on every surface in both themes. Do not use lighter greys.
- Class-string tokens for layout live in `src/design-system/tokens.ts` (`mfLayout`, `mfCard`, `mfModal`,
  `mfEntityForm`, `mfTable`, `mfKanban`, `mfTimeline`, …). Never hard-code hex or raw palette colours
  (`bg-amber-100`, `text-red-700`) in feature code.

### 1b. Size scale (Fibonacci, 2026-12)

Every length comes from one scale: **3 · 5 · 8 · 13 · 21 · 34 · 55 px** — CSS variables `--fib-*` in
`globals.css`, Tailwind spacing `f3 … f55` (`h-f34`, `px-f13`, `gap-f8`, `size-f21`). Do not use other
spacing, radius, height or icon values in shared components.

| What | Value | Token |
|---|---|---|
| Window frame (page canvas) | radius 34, squircle | `rounded-frame` |
| Panels, cards, popovers, menus, select lists, dialogs | radius 21 (frame 34 − gap 13), squircle | `rounded-card` |
| Tiles, textareas, multi-line fields, hints, info strips, kanban cards | radius 13, squircle | `rounded-tile` |
| Buttons, inputs, selects, search, view switcher, tabs, menu items | capsule at any single-line height; square ones are circles | `rounded-control` |
| Chips, count/tag badges, the Ctrl K key cap | capsule | `rounded-chip` |
| A capsule control whose height follows its content (`h-auto`: wrapping tab list, multi-line button) | 17 (half of 34) | automatic (`--radius-grow`) |
| Control height | 34 (compact 21 only in dense rows) | `h-f34`, Button `size="compact"` |
| Horizontal padding of a control / icon–label gap | 13 / 8 | `px-f13`, `gap-f8` |
| Icons | 21 in an icon-only 34 control (and menu-rail rows), 13 beside text | `size-f21`, `size-f13` |
| Type | body 13, section titles 21, large figures 34; captions and chips 12 | `text-sm`, `text-title`, `text-figure`, `text-xs` |
| Shadows | two levels: card (`shadow-soft` = `shadow-card`), floating (`shadow-panel` = `shadow-floating`) | |

- One shape family (owner decision, 2026-12): **everything small is a capsule or a circle, everything large
  is a soft rounded panel.**
- Panels stay concentric: frame 34 → cards and panels 21 → tiles 13.

### 1c. Corner study (2026-12)

Why the values above, and why they hold when an element grows:

1. **Curvature, not only radius.** A plain `border-radius` is a circular arc: the edge is straight
   (curvature 0) and then suddenly curved (1/r). The eye reads that jump as a slight kink, and it gets
   more visible as the radius grows (frame, cards). Apple draws *continuous* corners instead: the
   curvature ramps up from 0 at the straight edge. In CSS that is `corner-shape: superellipse(k)` with
   k > 1 (Chromium / WebView2).
2. **Depth.** At the same radius a superellipse cuts less of the corner: `squircle` (k = 2) cuts 54 %
   of a circle's depth (the depth along the diagonal is (1 − 2^(−1/n))·√2·R with n = 2^k), so it
   reads crisper; matching a circle's depth would need 1.84 × the radius.
3. **Owner's choice: B.** Three options were rendered side by side (tile 13, card 21, frame 34):
   A circle, B squircle at the same radius, C superellipse(1.7) at 1.528 × the radius (Apple's
   measured continuous corner with a circle's depth). The owner chose **B**: panels use
   `corner-shape: squircle` at radius 34 / 21 / 13 — continuous curvature, crisper corners.
   Engines without `corner-shape` (WebKitGTK on Linux) fall back to the plain radius.
4. **Capsules that grow.** A capsule radius on something whose height follows its content (a tab list
   on two lines, a multi-line button) turns it into a large stadium. Such controls (`h-auto` with
   `rounded-control` / `rounded-chip`) get a fixed 17 (half of 34) instead; single-line controls stay
   capsules at any height (34, or the 40–44 px some screens still set), and square ones stay circles.
   Capsules keep circular ends (no squircle), like Apple's buttons.
5. **The rail mark follows its tab.** The active tab has a capsule end (radius 17); the orange mark
   inside it is a short curved line concentric with that end (radius 12 = 17 − 5), 13 px tall, an even
   3 px thick with round ends, instead of a straight bar inside a curve.

- One Lucide stroke width (1.75) everywhere, set once in `globals.css`.

## 2. Status tones — one colour vocabulary

`src/design-system/tone.ts`. Every business status maps to one of seven tones; the same meaning has the
same colour in every module.

| Tone | Meaning | Examples |
|---|---|---|
| `neutral` | not started, archived | draft, closed, deferred |
| `info` | queued, waiting on someone else | submitted, planning, ready |
| `progress` | work happening | in progress, in review |
| `attention` | the reader must decide (orange) | awaiting approval, on hold |
| `warning` | at risk | due soon, clarification requested, low stock |
| `success` | done and accepted | approved, completed, verified |
| `danger` | failed, overdue, blocked, cancelled, safety | overdue, cancelled, permit missing |

- Add a module's map next to the existing ones (`WO_STATUS_TONE`, `DI_STATUS_TONE`, `DI_URGENCY_TONE`,
  `URGENCY_TONE`) and render with `<StatusChip label={t(...)} tone={toneOf(MAP, code)} />`.
- **A state is shown by the mark that fits its meaning, never as a pill.** One component, `StatusChip` (and
  `<Badge tone=…>` for a state rendered as a badge), five `kind`s; the label always stays (regular weight,
  normal text colour, no background, no border): colour is never the only signal.
  1. `equipment` — the **voyant** (13 × 21 housing, one 7 × 14 bar in the tone colour, glow in dark mode
     only). **Only** the operational state of a piece of equipment (in service, under maintenance, out of
     service, in stock, scrapped). A test fails if anything else renders it.
  2. `cycle` — **cycle progress**: 5 segments (13 × 5, 3 gap) filled up to the record's place in its
     lifecycle; blue in progress, green when done, amber when waiting
     (on hold for parts or a shutdown, returned, deferred), red only when suspended or stopped (cancelled,
     expired, failed, missed), grey when retired (superseded, scrapped, a rejected study decision).
     Pass `flow` + `code` (`design-system/cycle.ts`: work order, request, permit, requisition / PO / receipt,
     repair order, count session, PM occurrence / plan / version, inspection round, anomaly, report run,
     study decision, training attendance …). A flow's `main` list is the module's own status order (checked
     against the Rust state machine / service list in `cycle.test.ts`) — never invent an order here.
  3. `level` — **level bars** for priority, urgency, criticality, severity: 3 rising bars (4 wide, 5 / 9 / 13
     tall) filled to the level; red for the top, amber for the middle, grey for the low. Pass `level` (1–3).
  4. `flag` (the default) — an **icon that matches the meaning** (check, star, clock, alert …) in the tone
     colour; with no `icon` the tone's own icon (`TONE_ICON`). Markers: installed, recommended, expired,
     to review, internal …
  5. `plain` — the label alone; `muted` when the state is "off" (inactive, archived).
  Count and tag badges ("12", a family name) keep the plain `Badge` look: only states get a mark.
- Tone reading: red is only for out of service, failed, expired, blocked or cancelled; planned, in-progress
  and "under maintenance" states are amber/orange (`attention`/`warning`); blue is informational or in
  stock; grey is draft, closed or retired; green is done / in service.
- There are no tinted pill class maps any more (`*_STYLE`, `toneChipMap`, `mfTone[…].chip` on a state):
  a state is `StatusChip` or `<Badge tone>`, nothing else.
- Labels are always translated. A raw status code on screen is a bug.
- Kanban boards (`components/kanban`) use the same tones: lane dot = the list chip tone of the lane's
  status, card accent and urgency chip = `urgencyTone(code)`. When a board lets cards change column, the
  engine offers drag and drop, a "Move to" menu on the card and Alt+←/→ on the focused card.

## 3. Module page anatomy (OT/DI pattern)

```
ModulePageShell
├─ header: icon · title · count badge            [Create] [ViewToggle] [Filters] [Refresh]
├─ filterBar: SmartFilterBar + module context strip (e.g. review queue)
└─ workspace: ErrorState | TruncationNotice + view (DataTable | Kanban | Calendar | Dashboard)
   + archive panel, detail dialog, form dialog
```

- `ModulePageShell` (`components/layout`): pass `icon`, `title`, `count`, `actions`, `filterBar`;
  `bodyClassName={null}` when the view manages its own padding.
- `ModuleHeaderControls`: `ViewToggle` (radio group, hides permission-gated views), `FilterToggleButton`
  (shows the active-filter count when closed), `RefreshButton`. All icon-only controls have an accessible
  name and are 34 × 34 (the one control height, §1b). The create button uses `mfLayout.primaryAction`, inside `PermissionGate`.
- One search box per page: the `SmartFilterBar`. Do not also turn on `DataTable searchable`.
- Lists: load pages from the backend (`limit` ≤ backend maximum, `offset`) and show `TruncationNotice`
  with "load more" whenever `items.length < total`. Never cap silently.
- Detail: centred dialog (`UX_DETAIL_DIALOG_PATTERN.md`), header with code, title, status chips and linked
  record badges (`LinkedEntityBadge`), body with info grid and tabs, footer with lifecycle actions.
- Forms: `EntityFormDialog` family (`UX_ENTITY_FORM_DIALOG_PATTERN.md`).

## 4. States

| Situation | Use |
|---|---|
| Loading the main content | `LoadingState` (or DataTable skeleton rows) |
| Main content failed to load | `ErrorState error={err} onRetry={reload}` in place of the content |
| Loaded, nothing matches | `EmptyState` with what to do next |
| Only part of the records shown | `TruncationNotice` with load more |
| An action failed (save, transition) | the global IPC toast only; inline only for field-specific messages |
| Destructive or irreversible action | `ConfirmDialog` naming the action; never `window.confirm` |

`describeAppError(err)` (`src/lib/app-error.ts`) turns any failure into translated text; it is shared by
the global toast and `ErrorState`. Never render `String(err)` or `err.message` directly
(IPC rejects are plain objects → "[object Object]").

## 5. KPI tiles

`KpiTile` (`components/metrics`): label, pre-formatted value (`useFormatters`), unit, one-line hint.
Grey by default; a `tone` only for an exception (overdue > 0 → `danger`). When the figure has a list
behind it, pass `onOpen` so the tile opens that filtered list. Every KPI states its period and unit.

## 6. Writing and data on screen

- FR and EN for every string (`t()` keys in both `src/i18n/*/` and `src/i18n/locale-data/*/`).
- No database ids, uuids, raw codes, JSON or English backend messages on screen. Show codes users know
  (OT-2026-0144) and names.
- Dates, numbers and money through `useFormatters()` (app language, tenant currency).
- Every record reference that has a screen is a link to it (`LinkedEntityBadge`).
- A button either works, or is removed, or is disabled with a visible reason.

## 6b. Motion (2026-12)

Owner brief: smooth buttons and morphs, nothing else moving. Tokens sit next to the `--fib-*` tokens
in `src/styles/globals.css`; the rules are in the "Motion" sections at the end of that file.

- **Tokens:** `--motion-instant` 100 · `-fast` 160 · `-base` 240 · `-slow` 320 · `-exit` 120 ms;
  `--ease-spring-snappy` (spring 600 / 28 / 1, small overshoot: press release, icon swap, success) and
  `--ease-spring-soft` (spring 380 / 32 / 0.7, no overshoot: morphs); `--lift` −1 px, `--press-scale`
  .97, `--stagger` 14 ms. The springs are real spring curves sampled into `linear()`.
- **Only `translate`, `scale` and `opacity` animate** (plus width / height of the sliding tab pill),
  never layout. Hover never moves anything around a control.
- **Button:** filled variants lift 1 px on hover; every button squeezes to 97 % on press. `loading` /
  `success` props swap the label for a small spinner / check inside the same box.
- **Tabs:** one pill slides under the active tab. **Menus and selects:** open from the trigger (scale
  .92 → 1, items stagger 14 ms, the first eight). **Dialogs:** grow out of the control that opened them;
  sheets slide in from their edge.
- **Loader:** the animated logo (`MaintafoxLoader`) is the only large wait indicator: `LoadingScreen`
  (app start, session check), `PageLoader` (a page loading), `BusyPanel` (a long action, in place of its
  result). Inline spinners in 34 px controls stay small icons.
- **`prefers-reduced-motion: reduce`** switches every animation and transition off; the loader shows its
  first frame.
- Preview: `motion-preview.html` (dev server) shows all of it on one page (`#dark`, `#boot`).

## 7. Accessibility

- Targets: one control height of 34 px for module chrome, top bar and form controls (owner decision,
  2026-12, replacing the earlier 44 px chrome targets); compact 21 px only in dense rows, always with
  spacing so neighbouring targets stay apart (WCAG 2.5.8, minimum 24 px).
- Keyboard: every action reachable by Tab; visible focus ring (`ring-ring`); dialogs trap focus (Radix).
- Contrast: AA for text; status is never colour-only (chips carry a label).
