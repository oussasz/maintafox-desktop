# Changelog

All notable changes to Maintafox Desktop are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> **Important:** The `[Unreleased]` section must contain at least one entry before a PR
> may be merged to `main`. The release workflow moves `[Unreleased]` content to a dated
> version entry and creates a Git tag.

---

## [0.9.5] — 2026-12-21

The 0.9.5 test version, for internal test PCs only (not for plant data). Release notes for users:
`docs/release/notes/0.9.5.en.md` and `0.9.5.fr.md` (everything merged since the 0.9.4 bump).

### Added

- The company's own logo at the top of the side menu, on every PC (Settings › General): shown as it
  is when it carries the name, with the company's name beside it when it is only an icon. Colours
  that would vanish on the navy menu give a white version, or an own one; prints keep the original.
- One page for every document printed from the screens (work order, request, request approval, purchase
  order, issue slip, isolation tag and sheet, study, organisation): the company's header and footer,
  "page x / y", column titles repeated on each page. The content of isolation tags and sheets does
  not change.
- Header and footer written on the page itself (Settings › General): layouts, pictures, columns and
  tables, text size and colour, fields that fill themselves, full preview. A header already saved
  keeps its text. "Document confidentiel" now prints only when the company writes it.
- First steps for a new plant: a short welcome, then a list on the home page (site, machine, team,
  technician, order, closing) whose ticks come from the plant's own records; it can be hidden and
  opened again from the new "?" menu.
- The first site of a new company, step by step: the Organisation screen shows the next one (draft,
  levels Site, Workshop and Line, site, publication) until the site is in service.
- Guided tours of 3 to 5 stops for the home page, organisation, equipment, requests, work orders,
  planning, preventive maintenance, stock and personnel: offered once per person in a new plant,
  skippable at every stop, and opened again from "?" or the help page. A plant that already existed
  is never greeted as new.

### Changed

- Sign-in without a network works for a person who already signed in on this PC or phone with one,
  while the licence is valid and its offline period runs (72 hours by default, 7 days at most, counted
  from the last contact with the licence server). It was always refused before. A first sign-in, an
  expired or revoked licence, a revoked device and a clock set back stay refused, and each refusal says
  what to do.
- Settings › Working rules: two new rules per site, off by default. The author of a maintenance plan
  may approve and publish it (until this rule is set, plans follow the shared self-approval rule as
  before), and the author of a purchase request or order may approve it once every site has the rule
  on, within their approval limit. "I decide alone" switches on at once the five rules one manager
  needs; permits, isolations, reliability decisions and stock counts do not change.
- A refusal that a working rule lifts (own request, breakdown, own verification, plan, purchase) opens
  the rules page for an administrator and tells anyone else to ask one.
- Spare parts: the VAT categories 9 % and 19 % are offered on every plant, new or installed; the
  existing categories and articles are unchanged.
- Qualification overrides recorded before this version must be recorded again by the supervisor:
  synchronise every device, then upgrade them together (#529).
- A reopened work order must be verified again before it closes: only a technical verification made
  after the latest reopening counts, for a close received from another PC too, and a machine stopped
  by a breakdown stays held until then (#537).
- Permits: a PC showing a reported lock removal it could not accept starts, resumes and activates
  nothing under that permit until the lock is checked on site and settled in the sync centre (#528).
- The licence notice and its password window no longer show over the lock screen; the log records
  the start and end of each unlock (#531).
- Permits: "Dépannage", "Nouvel OT" and the equipment form say before saving that a permit is
  required, with the plant rule that asks for it; without such a rule nothing is said. The rules and
  the gates did not change.
- A machine stopped by a breakdown shows "Arrêté (panne)" and its work order in the equipment list,
  the record and the equipment picker, until its return to service is confirmed, and counts as down
  in the counters of the equipment list.
- Maintenance plans: changing the unit of a period takes that unit's usual number unless one was
  typed; a plan not active yet says what is left to do; a due date has "Créer l'ordre de travail".
- "Soumettre vérification" says in writing why it is greyed.
- The Inter font ships with the PC app (SIL OFL 1.1) instead of relying on a font installed on the PC.
- Version set to `0.9.5` in `package.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock` and
  `src-tauri/tauri.conf.json`.
- Every PC of a site must be updated to 0.9.5 together: older versions are refused when they send
  preventive-maintenance or work-order changes without author information (see `KNOWN_LIMITS`).
- Release notes extended with what merged after the first draft: the "Depuis hier" overview panel and
  equipment tiles (#474, #468), layout fixes on lists, budget, reference data, reliability and
  habilitations (#470, #472, #475, #476, #478, #480), the inspection control chart (#469), the
  planning timeline and crew load (#473, #479), the personnel skill and qualification maps (#477), and
  the phone work-order execution, parts and failure coding, scan and equipment card, and photos
  (#471, #481, #482, #483).
- MTTR and operational availability explanations now say the downtime starts at the machine stop
  recorded on the breakdown work order (the time of the breakdown if no stop is recorded; the
  work start on other corrective work orders); no formula changed (#474 and its wording follow-up).
- The per-site self-approval rule now names everything it covers: reliability decisions, work permits,
  maintenance plans and stock counts (these only when there is a single planning site). The rule itself
  did not change.
- The local assistant's failure-coding proposal (close-out and the "À structurer" queue) is switched
  off: its measured results were not good enough (#516, #517). It was in the 0.9.4 test build only.
- Release notes corrected for what merged after the version was set (#486 to #519), below.

### Fixed

- Synchronisation: the request and order lines of a non-stock part travel with their work-order line
  (each was refused before it was sent, one conflict per line). Lines already refused go out, or are
  applied, after the update, and their open conflicts close (#583).
- Finance: « Imputer les coûts tardifs » and the automatic booking of late costs no longer wait for
  received rows that are never applied, such as a user's signing key (#585).
- Non-stock parts: the completion check names the purchase that is waited for, the return to the
  supplier is no longer offered where it is always refused, and the refusals about an open purchase say
  how to end it: its order, then its request (#585 and its text follow-up).
- The company's logo prints on documents from a Linux PC too: it was left out there, and the message
  wrongly said that the picture was too heavy. A picture that cannot be placed now gives the true
  reason, and the document still prints.
- Phone: the notification of a new work order is raised by the engine after a synchronisation, so it
  can arrive while the app is in the background (the page's timers stop there), for as long as
  Android keeps the app running and unlocked — possibly only some minutes. The question about
  notifications now says so. Not yet seen on a real phone.
- Work orders, requests and personnel: a list that stayed narrowed after leaving and coming back
  shows the searched text and the filters again, and "Reset filters" works.
- An order verified again after a reopening no longer shows "Self-verified" because of the earlier,
  void verification.
- Settings › Working rules: the open page follows a synchronisation, so a rule the server refused
  stops showing as on.
- Phone: sign-in is offered once the first download is complete, instead of refusing a good account
  while the data is still arriving; the "connection needed" screen moves on by itself.
- Home: « Blocked work orders » counts the blocked work orders (it showed 0 while the planning page
  showed them), and the home cards recalculate the backlog before counting it, as the planning page
  does on opening.
- Planning: a work order closed, started or cancelled (and a preventive occurrence or request no
  longer waiting) leaves the backlog and every count at once, comes back if reopened to planning, and
  « Commit to schedule » refuses it when opened, in plain words.
- Planning: a preventive occurrence and its work order are one line of the backlog, not two — the work
  order's once it is in planning, the occurrence's while the order is a draft or cancelled. A slot held
  by either takes the job out of the backlog and the « to commit » bars.
- Dashboard « Failure modes » and the reliability report name the failure mode of each failure (every
  one showed as « no mode »).
- Work order checklist: « crew qualified » no longer ticks when a member of the assigned team would be
  refused at the start; they are named, without blocking (the start still refuses each of them).
- Phone: a work order photo taken or refused is kept until the app is closed, another person signs
  in, the phone is erased or it is deleted, and photos are never attached or shown under another
  person; the phone stays open while it is used and is unlocked in place; a session that reaches its
  maximum length asks for the password over the open screens (#487, #488).
- Phone: the licence is checked and the access renewed by itself; tabs, permit names, Android bars,
  the article name of a part and the quantity message are corrected (#512).
- Walk-through corrections on the PC: completion dialog, permit to-do list, work order list and
  board, numbers and notices (#490, #495); inspection answers, required fields of a new plan, issue
  counter (#496).
- Sessions and signing: the session ends at sign-out and at the next start, a new page on change of
  person, last changes signed before a session ends, a new signing key after a password change
  (#493, #494, #495, #500).
- Licence and synchronisation: the sign-in licence check stays quiet for people who cannot act on
  it, a licence update waiting over a day is shown to whoever is signed in, and a failed check
  within the offline period no longer stops synchronisation (#491, #512).
- Permits: live permits listed by type name when there are several or a required one is missing, the
  card never green while a required permit is missing, safety notices kept inside the window; a
  released permit can no longer be cancelled (#498, #503, #504).
- Inspections: a finding's danger to people is asked, its equipment can be chosen; no invented
  symptom on requests created by the system (#498, #501, #512).
- Planning and work orders: rest days and holidays from the site calendar, unknown cause at
  close-out, close-out blocking reasons and history wording, pause reasons and interruptions shown
  on the PC, choosing an urgency no longer stops the screen (#497, #499, #502, #512).
- Old chart components and the unused charting library removed (#486).
- Work orders: the technician's qualification is checked again when work starts, resumes or is
  reopened (#513).
- Synchronisation: the author of a start, finish, close or cancellation received from another device
  is checked again (#511).
- Licence: the background check no longer opens the password dialog by itself; the finishing report
  is shown on the order, the printed sheet and the phone (#514).
- Permits: lifting a permit requirement needs the right to read the work order; fewer false safety
  reviews for suspensions lifted elsewhere (#518, #519).

---

## [0.9.4] — 2026-12-11

The complete 0.9.4, for internal test PCs only (not for plant data). Release notes for users:
`docs/release/notes/0.9.4.en.md` and `0.9.4.fr.md` (everything merged since v0.9.3).

### Changed

- Version set to `0.9.4` in `package.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock` and
  `src-tauri/tauri.conf.json`.
- The v0.9.3 release line is merged into the dev branch, so a tag cut from it carries the updater
  public key, the release notes and the release-only fixes.

---

## [0.9.0] — 2026-10-21

Phase 8 test installer, for internal test PCs only (Internal release ring), not for plant data.
Release notes for users: `docs/release/notes/0.9.0.en.md` and `0.9.0.fr.md`.

### Changed

- Version set to the plain release version `0.9.0` in `package.json`, `src-tauri/Cargo.toml`
  and `src-tauri/tauri.conf.json` (the release catalog accepts only MAJOR.MINOR.PATCH), so the
  first customer release `1.0.0` is a normal update for test PCs.

---

## [0.4.0-dev] — 2026-04-17

Phase 4 pre-release after repository history unification: the advanced Phase 4 control-plane
and desktop baseline is merged with the official `main` line, release-control compliance
artifacts are retained, and CI/changelog alignment is restored from `origin/main`.

### Added

- Unified baseline combining Phase 4 advanced core (`a0a3785` lineage) with official
  repository structure and PR history (including release control documentation).
- `docs/RELEASE_CONTROL_COMPLIANCE_REPORT.md` and related compliance workflow alignment.

### Changed

- Version bump to `0.4.0-dev` per `docs/VERSIONING_POLICY.md` (Phase 4 — `0.4.x` range).

---

## [Unreleased]

### Added

- Local AI assistants Dalil (technicians) and Marko (engineers), optional and offline (ADR-006):
  Settings › Assistant IA installs a verified model on the PC (`ia.manage`, step-up, audited),
  the rail item appears once it is installed, and the assistant page answers maintenance
  questions with the plant's own cards (the attached work order or equipment, or any code typed
  in the question, with its figures and latest work orders) followed by short steps, checks and
  safety points linked to those records, reading only what the person may see (`ia.use`). Models
  carry our own names (Maintafox IA Standard / Léger); the engine is bundled (`pnpm fetch:llama`,
  pinned SHA-256).
- UI: motion system — the animated Maintafox loader for app start, page loading and long actions;
  smooth button hover / press / loading → success, sliding tab pill, menu / select / dialog open
  animations; all off under reduced motion (`docs/DESIGN_SYSTEM.md` §6b)
- Org: Structure model service — versioned schema lifecycle (draft → active →
  superseded → archived) with atomic publish transition (P2-SP01-F01-S1)
- Org: Node type service — tenant-defined vocabulary with 5 capability flags
  (`can_host_assets`, `can_own_work`, `can_carry_cost_center`, `can_aggregate_kpis`,
  `can_receive_permits`), root-type uniqueness, draft-model guard (P2-SP01-F01-S2)
- Org: Relationship rules service — parent-child type pairing rules with duplicate
  prevention, draft-model guard, and JOINed label denormalization (P2-SP01-F01-S2)
- Org: 11 IPC commands (`list_org_structure_models`, `get_active_org_structure_model`,
  `create_org_structure_model`, `publish_org_structure_model`,
  `archive_org_structure_model`, `list_org_node_types`, `create_org_node_type`,
  `deactivate_org_node_type`, `list_org_relationship_rules`,
  `create_org_relationship_rule`, `delete_org_relationship_rule`) with `org.view` /
  `org.admin` permission gates (P2-SP01-F01-S3)
- Org: `org-service.ts` — frontend IPC wrappers for all 11 org commands (P2-SP01-F01-S3)
- Org: `org-store.ts` — Zustand store caching active model, node types, and relationship
  rules with `loadActiveModelConfig()` action (P2-SP01-F01-S3)
- Org: `org.view`, `org.manage`, `org.admin` permission seeds; `org.admin` marked
  dangerous with step-up required (P2-SP01-F01-S3)
- Org: 29 integration tests covering structure model lifecycle, node type CRUD,
  capability flags, root-type uniqueness, relationship rules, and draft-model
  guards (P2-SP01-F01)
- Shared: `OrgStructureModel`, `OrgNodeType`, `OrgRelationshipRule`,
  `CreateStructureModelPayload`, `CreateOrgNodeTypePayload`,
  `CreateRelationshipRulePayload` types added to `shared/ipc-types.ts` (P2-SP01-F01-S3)
- Shell: Role-scoped sidebar — nav items filtered by `usePermissions().can()` with
  `requiredPermission` field on 24 of 27 items; 3 always-visible (dashboard,
  notifications, profile); empty groups auto-hidden (P2-SP00-F03-S1)
- Shell: Command palette (`⌘K` / `Ctrl+K`) — Dialog-based search over nav-registry
  with bilingual matching, permission filtering, and keyboard navigation (P2-SP00-F03-S2)
- Shell: `useNotificationCount` polling hook — queries `get_unread_notification_count`
  IPC every 30 s with silent fallback to 0 when backend unavailable (P2-SP00-F03-S3)
- Shell: `useDeviceTrustStatus` hook — fetches device trust status from Rust backend
  with silent fallback to `unknown` (P2-SP00-F03-S3)
- Shell: User menu enhancements — session time-remaining indicator and device trust
  badge (`SessionTimeIndicator`, `DeviceTrustBadge`) in TopBar dropdown (P2-SP00-F03-S3)
- Shell: Sidebar verification tests — 4 tests covering admin/non-admin/always-visible/
  empty-group scenarios (P2-SP00-F03-S1)
- i18n: Added `commandPalette.title`, `session.timeRemaining`, `session.expired`,
  `session.active`, `device.trusted`, `device.untrusted` keys to FR and EN shell
  namespaces (P2-SP00-F03)
- Monorepo scaffold: Tauri 2.x + React 18 + TypeScript 5 workspace structure
- Rust application core with `AppError` typed error system and `AppResult<T>` alias
- `health_check` IPC command with typed `HealthCheckResponse` contract in `shared/ipc-types.ts`
- SQLite local data plane with WAL mode and initial system schema migrations
  (system_config, trusted_devices, audit_events, app_sessions, user_accounts, roles,
  permissions, role_permissions, user_scope_assignments)
- Database developer tooling: `db:seed` and `db:reset` scripts with baseline seed data
  (6 system roles, admin account, system config entries)
- pnpm workspace with full TypeScript strict configuration
- ESLint 9 flat config, Prettier, Biome, and lint-staged pre-commit hooks
- Vitest test setup with Tauri IPC mock and jsdom environment
- GitHub Actions CI pipeline: lint, Rust quality, frontend tests, Tauri build check,
  security audit jobs
- Staging promotion workflow (`staging-promote.yml`)
- Git branching strategy: feature/fix/hotfix/chore branches with protection rules reference
- PR template with Supervisor Acceptance block and Definition of Done checklist
- Issue templates: Bug Report and Supervisor Feedback
- One-command development environment setup scripts (PowerShell and Bash)
- Environment preflight checker (`check-env.ts`) with PASS/FAIL table output
- Secrets management policy and `.env.example` with security prohibitions documented
- `.gitleaks.toml` secret scanning configuration with allowlisted placeholder patterns
- GitHub environments reference (`.github/environments.md`) for staging and production
- Architecture Decision Records (ADR-001 through ADR-005)
- Coding standards documents: frontend (CODING_STANDARDS_FRONTEND.md) and
  Rust (CODING_STANDARDS_RUST.md)
- Code review guide with 25-item checklist
- French-first i18n architecture with `fr/` and `en/` locale namespaces (`common.json`)
- Rust toolchain pinned to stable with MSRV 1.78 via `rust-toolchain.toml`
- Changelog and versioning governance (VERSIONING_POLICY.md, RELEASE_CHECKLIST.md)
- IPC Command Registry (`IPC_COMMAND_REGISTRY.md`) with `health_check` as first entry
- Team working agreements defining roles, sprint protocol, Definition of Done, change
  request protocol, and escalation conditions (WORKING_AGREEMENTS.md)
- Agent onboarding guide with environment setup, branch naming convention, sprint
  execution rules, and "What You Must Never Do" constraints (ONBOARDING_GUIDE.md)
- Desktop shell: Tauri window configuration with minimum 1024×600, hidden at startup
- Desktop shell: Single-instance enforcement (second launch focuses existing window)
- Desktop shell: Startup sequence (DB ready → migrations → entitlement cache → ready)
- Desktop shell: System tray with Show/Hide/Quit (French labels)
- Desktop shell: Window state persistence (size, position, maximized state)
- Desktop shell: Minimize-to-tray on OS close-button
- Tests: WindowState serialization, StartupEvent serialization (8 unit tests)
- Scripts: audit-tauri-conf.ts for CSP, capability, and window constraint verification
- Rust core: `AppState` struct with db pool, config cache, session stub, and task supervisor (`state.rs`)
- Rust core: `BackgroundTaskSupervisor` with spawn, cancel, status, and graceful shutdown (`background/mod.rs`)
- Rust core: Graceful shutdown hooked into Tauri `WindowEvent::Destroyed`
- Rust core: IPC commands `get_app_info` and `get_task_status` (`commands/app.rs`)
- Frontend: `src/services/app.service.ts` — typed service wrappers for `health_check`, `get_app_info`, `get_task_status`
- Frontend: `src/assets/logo/` — SVG and PNG logo assets with color and white variants; barrel export via `index.ts`
- Frontend: `src/vite-env.d.ts` — Vite client type reference for asset imports
- Docs: `IPC_COMMAND_REGISTRY.md` updated to 3 commands with summary table and rules
- Shared: `AppInfoResponse` and `TaskStatusEntry` types added to `shared/ipc-types.ts`

---

## Version History

*No released versions yet. Version 1.0.0 targets Phase 5 completion.*
