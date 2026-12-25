# IPC Command Registry

Every Tauri IPC command exposed by the Maintafox Rust application core must be registered
in this file. Adding a command to `tauri::generate_handler![]` without a corresponding
entry here will fail the PR checklist review.

## Format

Each entry must include:
- **Command name** (exact Rust function name used in `generate_handler![]`)
- **Location** (file path in `src-tauri/src/commands/`)
- **Input types** (Rust struct name and TypeScript equivalent in `shared/ipc-types.ts`)
- **Output type** (Rust type and TypeScript equivalent)
- **Auth required** (whether the command requires a valid session)
- **Phase** (which phase or sprint introduced this command)
- **Description** (plain-language purpose of the command)

---

## Registered Commands

### `health_check`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/mod.rs` |
| **Input** | None |
| **Output** | `AppResult<HealthCheckResponse>` → `{ status, version, db_connected, locale }` |
| **TS Type** | `HealthCheckResponse` in `shared/ipc-types.ts` |
| **Auth required** | No |
| **AppState fields** | `config` (read) |
| **TS Service** | `app.service.ts::healthCheck` |
| **Phase** | Phase 1 · Sub-phase 01 · File 01 · Sprint S1 (expanded in Sub-phase 02 · File 02 · S1) |
| **Description** | Returns application health status, version, DB connectivity, and default locale. Used by the frontend to verify the IPC bridge and managed state are operational on startup. |

---

### `get_app_info`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/app.rs` |
| **Input** | None |
| **Output** | `AppResult<AppInfoResponse>` → `{ version, build_mode, os, arch, app_name, default_locale }` |
| **TS Type** | `AppInfoResponse` in `shared/ipc-types.ts` |
| **Auth required** | No |
| **AppState fields** | `config` (read) |
| **TS Service** | `app.service.ts::getAppInfo` |
| **Phase** | Phase 1 · Sub-phase 02 · File 02 · Sprint S3 |
| **Description** | Returns static build metadata (version, debug/release, OS, architecture) and runtime config (app name, default locale). Always callable before authentication. |

---

### `get_task_status`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/app.rs` |
| **Input** | None |
| **Output** | `AppResult<Vec<TaskStatusEntry>>` → `TaskStatusEntry[]` |
| **TS Type** | `TaskStatusEntry` in `shared/ipc-types.ts` |
| **Auth required** | No |
| **AppState fields** | `tasks` (read) |
| **TS Service** | `app.service.ts::getTaskStatus` |
| **Phase** | Phase 1 · Sub-phase 02 · File 02 · Sprint S3 |
| **Description** | Returns the current status of all tracked background tasks. Returns an empty array in Phase 1 (no tasks spawned yet). Used for diagnostics and the startup experience. |

---

### `shutdown_app`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/app.rs` |
| **Input** | None |
| **Output** | None (process exits) |
| **TS Type** | — |
| **Auth required** | No (local desktop, any session) |
| **AppState fields** | `tasks` (shutdown) |
| **TS Service** | `invoke("shutdown_app")` |
| **Phase** | Phase 1 · Sub-phase 02 · File 04 · Sprint S3 |
| **Description** | Gracefully shuts down the application. Cancels all background tasks via the supervisor, then calls `app.exit(0)`. Intended for the quit menu item and tray "Quit" action. |
| **PRD Ref** | §14.2 — Reliability and Recovery |

---

### `list_lookup_domains`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/lookup.rs` |
| **Input** | `filter?: LookupDomainFilter`, `page?: PageRequest` |
| **Output** | `AppResult<Page<LookupDomainSummary>>` |
| **TS Type** | `Page<LookupDomainSummary>` in `shared/ipc-types.ts` |
| **Auth required** | No (Phase 1; RBAC added in Sub-phase 04) |
| **AppState fields** | `db` (read) |
| **TS Service** | `lookup-service.ts::listLookupDomains` |
| **Phase** | Phase 1 · Sub-phase 03 · File 03 · Sprint S3 |
| **Description** | Returns a paginated list of all lookup domains. Called by the Lookup Manager admin page and any filter panel that needs to enumerate available governed vocabularies. |
| **PRD Ref** | §6.13 Lookup Reference Data Manager |

---

### `get_lookup_values`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/lookup.rs` |
| **Input** | `domain_key: string` |
| **Output** | `AppResult<Vec<LookupValueOption>>` → `LookupValueOption[]` |
| **TS Type** | `LookupValueOption` in `shared/ipc-types.ts` |
| **Auth required** | No (read-only reference data) |
| **AppState fields** | `db` (read) |
| **TS Service** | `lookup-service.ts::getLookupValues` |
| **Phase** | Phase 1 · Sub-phase 03 · File 03 · Sprint S3 |
| **Description** | Returns all active values for a given domain key. Primary call for populating dropdowns, filter chips, and badge resolvers across all modules. |
| **PRD Ref** | §6.13 |

---

### `get_lookup_value_by_id`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/lookup.rs` |
| **Input** | `value_id: i32` |
| **Output** | `AppResult<LookupValueRecord>` |
| **TS Type** | `LookupValueRecord` in `shared/ipc-types.ts` |
| **Auth required** | No |
| **AppState fields** | `db` (read) |
| **TS Service** | `lookup-service.ts::getLookupValueById` |
| **Phase** | Phase 1 · Sub-phase 03 · File 03 · Sprint S3 |
| **Description** | Resolves a single lookup value by its integer id. Called when rendering a stored FK as a labeled badge or detail field. |
| **Errors** | `NOT_FOUND`, `DATABASE_ERROR` |
| **PRD Ref** | §6.13 |

---

### `run_integrity_check`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/diagnostics.rs` |
| **Input** | None |
| **Output** | `AppResult<IntegrityReport>` → `{ is_healthy, is_recoverable, issues, seed_schema_version, domain_count, value_count }` |
| **TS Type** | `IntegrityReport` in `shared/ipc-types.ts` |
| **Auth required** | No |
| **AppState fields** | `db` (read) |
| **TS Service** | `diagnostics-service.ts::runIntegrityCheck` |
| **Phase** | Phase 1 · Sub-phase 03 · File 04 · Sprint S2 |
| **Description** | Runs the database integrity check and returns a structured report. Called by the frontend on startup and from the diagnostics panel. Checks table existence, seed version, required domains, and minimum value counts. |
| **Errors** | `DATABASE_ERROR` |
| **PRD Ref** | §14.2 Reliability and Recovery |

---

### `repair_seed_data`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/diagnostics.rs` |
| **Input** | None |
| **Output** | `AppResult<IntegrityReport>` → post-repair `IntegrityReport` |
| **TS Type** | `IntegrityReport` in `shared/ipc-types.ts` |
| **Auth required** | No (only callable during startup recovery screen) |
| **AppState fields** | `db` (read + write) |
| **TS Service** | `diagnostics-service.ts::repairSeedData` |
| **Phase** | Phase 1 · Sub-phase 03 · File 04 · Sprint S2 |
| **Description** | Re-applies the system seed data idempotently and re-runs the integrity check. Used for self-repair when the integrity check found recoverable issues. Safe to call even if seed data is already present. |
| **Errors** | `DATABASE_ERROR` |
| **PRD Ref** | §14.2 Reliability and Recovery |

---

### `login`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/auth.rs` |
| **Input** | `LoginRequest { username: string, password: string }` |
| **Output** | `AppResult<LoginResponse>` → `{ session_info: SessionInfo }` |
| **TS Type** | `LoginRequest`, `LoginResponse`, `SessionInfo` in `shared/ipc-types.ts` |
| **Auth required** | No |
| **AppState fields** | `db` (read + write), `session` (write) |
| **TS Service** | `auth-service.ts::login` |
| **Phase** | Phase 1 · Sub-phase 04 · File 01 · Sprint S2 |
| **Description** | Authenticate with a local username and password. On success, creates an in-memory session and returns session info. On failure, always returns the same opaque error message to prevent user enumeration. |
| **Errors** | `AUTH_ERROR: "Identifiant ou mot de passe invalide."` |
| **PRD Ref** | §6.1 Authentication & Session Management |

---

### `logout`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/auth.rs` |
| **Input** | None |
| **Output** | `AppResult<()>` → `null` |
| **TS Type** | — |
| **Auth required** | No (safe to call without session) |
| **AppState fields** | `session` (write) |
| **TS Service** | `auth-service.ts::logout` |
| **Phase** | Phase 1 · Sub-phase 04 · File 01 · Sprint S2 |
| **Description** | Clears the active session. Always succeeds, even if no session is active. |
| **Errors** | None |

---

### `get_session_info`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/auth.rs` |
| **Input** | None |
| **Output** | `AppResult<SessionInfo>` → `SessionInfo` |
| **TS Type** | `SessionInfo` in `shared/ipc-types.ts` |
| **Auth required** | No |
| **AppState fields** | `session` (read) |
| **TS Service** | `auth-service.ts::getSessionInfo` |
| **Phase** | Phase 1 · Sub-phase 04 · File 01 · Sprint S2 |
| **Description** | Returns the current session state. Always returns a valid `SessionInfo` with `is_authenticated: false` when no session is active. Called by the frontend on startup to determine which screen to show. |
| **Errors** | None |
| **PRD Ref** | §6.1 |

---

### `get_device_trust_status`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/auth.rs` |
| **Input** | None |
| **Output** | `AppResult<DeviceTrustStatus>` → `DeviceTrustStatus` |
| **TS Type** | `DeviceTrustStatus` in `shared/ipc-types.ts` |
| **Auth required** | Yes |
| **AppState fields** | `db` (read), `session` (read) |
| **TS Service** | `auth-service.ts::getDeviceTrustStatus` |
| **Phase** | Phase 1 · Sub-phase 04 · File 02 · Sprint S3 |
| **Description** | Returns the trust status of the current device for the logged-in user, including whether offline access is currently allowed and how many hours remain in the grace window. |
| **Errors** | `AUTH_ERROR` if no session |
| **PRD Ref** | §6.1 Trusted Device Registration |

---

### `revoke_device_trust`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/auth.rs` |
| **Input** | `{ device_id: string }` |
| **Output** | `AppResult<()>` → `null` |
| **TS Type** | — |
| **Auth required** | Yes + adm.users permission (SP04-F03) |
| **AppState fields** | `db` (read + write), `session` (read) |
| **TS Service** | `auth-service.ts::revokeDeviceTrust` |
| **Phase** | Phase 1 · Sub-phase 04 · File 02 · Sprint S3 |
| **Description** | Revokes offline trust for a specific device by row id. The device can still log in online. Used when a laptop is lost or stolen to prevent offline access with cached credentials. |
| **Errors** | `NOT_FOUND`, `AUTH_ERROR` |
| **PRD Ref** | §6.1, §12 Security |

---

### `get_my_permissions`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/rbac.rs` |
| **Input** | None |
| **Output** | `AppResult<Vec<PermissionRecord>>` → `PermissionRecord[]` |
| **TS Type** | `PermissionRecord` in `shared/ipc-types.ts` |
| **Auth required** | Yes |
| **AppState fields** | `db` (read), `session` (read) |
| **TS Service** | `rbac-service.ts::getMyPermissions` |
| **Phase** | Phase 1 · Sub-phase 04 · File 03 · Sprint S3 |
| **Description** | Returns the effective permission set for the currently authenticated user. Called after login to populate the frontend permission store so that `<PermissionGate>` and `usePermissions().can()` work without per-check round-trips. |
| **Errors** | `AUTH_ERROR` if no session |
| **PRD Ref** | §6.7 Role-Based Access Control |

---

### `verify_step_up`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/rbac.rs` |
| **Input** | `StepUpRequest { password: string }` |
| **Output** | `AppResult<StepUpResponse>` → `{ success: boolean, expires_at: string }` |
| **TS Type** | `StepUpRequest`, `StepUpResponse` in `shared/ipc-types.ts` |
| **Auth required** | Yes |
| **AppState fields** | `db` (read), `session` (read + write) |
| **TS Service** | `rbac-service.ts::verifyStepUp` |
| **Phase** | Phase 1 · Sub-phase 04 · File 03 · Sprint S2 |
| **Description** | Verifies the user's password for dangerous-action step-up authorization. On success, records the verification timestamp in the in-memory session. The step-up window (120 seconds) starts from this moment. Subsequent calls to `require_step_up!` or `require_permission!` (for dangerous permissions) will pass within this window. |
| **Errors** | `AUTH_ERROR` if no session or wrong password |
| **PRD Ref** | §6.7 Dangerous Action Guards |

---

### `get_locale_preference`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/locale.rs` |
| **Input** | None |
| **Output** | `AppResult<LocalePreference>` |
| **TS Type** | `LocalePreference` in `shared/ipc-types.ts` |
| **Auth required** | No |
| **AppState fields** | `db` (read) |
| **TS Service** | `locale-service.ts::getLocalePreference` |
| **Phase** | Phase 1 · Sub-phase 05 · File 01 · Sprint S3 |
| **Description** | Resolves locale through the precedence chain: user preference, tenant default, OS locale, then hard fallback (`fr`). Exposed without session so the login screen can initialize language correctly. |
| **PRD Ref** | §2.2 Strategic Objectives (Multilingual by design), §6.18 Settings |

---

### `set_locale_preference`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/locale.rs` |
| **Input** | `SetLocalePayload { locale: string, as_tenant_default?: boolean }` |
| **Output** | `AppResult<LocalePreference>` |
| **TS Type** | `LocalePreference` in `shared/ipc-types.ts` |
| **Auth required** | Yes (`require_session!`) |
| **AppState fields** | `db` (read + write), `session` (read) |
| **TS Service** | `locale-service.ts::setLocalePreference` |
| **Phase** | Phase 1 · Sub-phase 05 · File 01 · Sprint S3 |
| **Description** | Persists locale preference in `system_config`. Writes `locale.user_language` for user-level changes, or `locale.default_language` for tenant-level changes with `adm.settings` permission. Returns resolved locale payload after update. |
| **Errors** | `AUTH_ERROR` if no session, `PERMISSION_DENIED` for tenant-default without `adm.settings`, `VALIDATION_ERROR` for unsupported locale |
| **PRD Ref** | §2.2 Strategic Objectives (Multilingual by design), §6.18 Settings, §6.7 RBAC |

---

### `list_org_structure_models`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/org.rs` |
| **Input** | None |
| **Output** | `AppResult<Vec<OrgStructureModel>>` → `OrgStructureModel[]` |
| **TS Type** | `OrgStructureModel` in `shared/ipc-types.ts` |
| **Auth required** | Yes + `org.view` |
| **AppState fields** | `db` (read), `session` (read) |
| **TS Service** | `org-service.ts::listOrgStructureModels` |
| **Phase** | Phase 2 · Sub-phase 01 · File 01 · Sprint S3 |
| **Description** | Returns all structure models ordered by version number descending. Used by the org configuration UI to display model history and manage drafts. |
| **PRD Ref** | §6.2 Organization & Site Operating Model |

---

### `get_active_org_structure_model`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/org.rs` |
| **Input** | None |
| **Output** | `AppResult<Option<OrgStructureModel>>` → `OrgStructureModel \| null` |
| **TS Type** | `OrgStructureModel` in `shared/ipc-types.ts` |
| **Auth required** | Yes + `org.view` |
| **AppState fields** | `db` (read), `session` (read) |
| **TS Service** | `org-service.ts::getActiveOrgStructureModel` |
| **Phase** | Phase 2 · Sub-phase 01 · File 01 · Sprint S3 |
| **Description** | Returns the currently active structure model, or null if none has been published. Called by the org store on initialization and by any module that needs to know the current org schema. |
| **PRD Ref** | §6.2 |

---

### `create_org_structure_model`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/org.rs` |
| **Input** | `CreateStructureModelPayload { description?: string }` |
| **Output** | `AppResult<OrgStructureModel>` → `OrgStructureModel` |
| **TS Type** | `CreateStructureModelPayload`, `OrgStructureModel` in `shared/ipc-types.ts` |
| **Auth required** | Yes + `org.admin` (dangerous, step-up) |
| **AppState fields** | `db` (read + write), `session` (read) |
| **TS Service** | `org-service.ts::createOrgStructureModel` |
| **Phase** | Phase 2 · Sub-phase 01 · File 01 · Sprint S3 |
| **Description** | Creates a new structure model in draft status. Version number auto-increments from the highest existing version. Only admins with step-up can create models. |
| **PRD Ref** | §6.2 |

---

### `publish_org_structure_model`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/org.rs` |
| **Input** | `model_id: i32` |
| **Output** | `AppResult<OrgStructureModel>` → `OrgStructureModel` |
| **TS Type** | `OrgStructureModel` in `shared/ipc-types.ts` |
| **Auth required** | Yes + `org.admin` (dangerous, step-up) |
| **AppState fields** | `db` (read + write), `session` (read) |
| **TS Service** | `org-service.ts::publishOrgStructureModel` |
| **Phase** | Phase 2 · Sub-phase 01 · File 01 · Sprint S3 |
| **Description** | Publishes a draft model as the new active model. The previously active model transitions to superseded. Only draft models can be published. Validation (F04) must be called before this command. |
| **Errors** | `VALIDATION_ERROR` if model is not in draft status |
| **PRD Ref** | §6.2 |

---

### `archive_org_structure_model`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/org.rs` |
| **Input** | `model_id: i32` |
| **Output** | `AppResult<OrgStructureModel>` → `OrgStructureModel` |
| **TS Type** | `OrgStructureModel` in `shared/ipc-types.ts` |
| **Auth required** | Yes + `org.admin` (dangerous, step-up) |
| **AppState fields** | `db` (read + write), `session` (read) |
| **TS Service** | `org-service.ts::archiveOrgStructureModel` |
| **Phase** | Phase 2 · Sub-phase 01 · File 01 · Sprint S3 |
| **Description** | Archives a draft or superseded model. Active models cannot be archived — a new model must be published first. |
| **Errors** | `VALIDATION_ERROR` if model is active |
| **PRD Ref** | §6.2 |

---

### `list_org_node_types`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/org.rs` |
| **Input** | `structure_model_id: i32` |
| **Output** | `AppResult<Vec<OrgNodeType>>` → `OrgNodeType[]` |
| **TS Type** | `OrgNodeType` in `shared/ipc-types.ts` |
| **Auth required** | Yes + `org.view` |
| **AppState fields** | `db` (read), `session` (read) |
| **TS Service** | `org-service.ts::listOrgNodeTypes` |
| **Phase** | Phase 2 · Sub-phase 01 · File 01 · Sprint S3 |
| **Description** | Returns all node types for a given structure model, ordered by depth hint and label. Used to populate the node type configuration panel and tree-builder constraints. |
| **PRD Ref** | §6.2 |

---

### `create_org_node_type`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/org.rs` |
| **Input** | `CreateNodeTypePayload { structure_model_id, code, label, icon_key?, depth_hint?, can_host_assets, can_own_work, can_carry_cost_center, can_aggregate_kpis, can_receive_permits, is_root_type }` |
| **Output** | `AppResult<OrgNodeType>` → `OrgNodeType` |
| **TS Type** | `CreateOrgNodeTypePayload`, `OrgNodeType` in `shared/ipc-types.ts` |
| **Auth required** | Yes + `org.admin` (dangerous, step-up) |
| **AppState fields** | `db` (read + write), `session` (read) |
| **TS Service** | `org-service.ts::createOrgNodeType` |
| **Phase** | Phase 2 · Sub-phase 01 · File 01 · Sprint S3 |
| **Description** | Creates a node type in a draft structure model. Validates code uniqueness within the model and enforces single root-type constraint. Only draft models accept new node types. |
| **Errors** | `VALIDATION_ERROR` if model not draft, code duplicate, or second root type |
| **PRD Ref** | §6.2 |

---

### `deactivate_org_node_type`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/org.rs` |
| **Input** | `node_type_id: i32` |
| **Output** | `AppResult<OrgNodeType>` → `OrgNodeType` |
| **TS Type** | `OrgNodeType` in `shared/ipc-types.ts` |
| **Auth required** | Yes + `org.admin` (dangerous, step-up) |
| **AppState fields** | `db` (read + write), `session` (read) |
| **TS Service** | `org-service.ts::deactivateOrgNodeType` |
| **Phase** | Phase 2 · Sub-phase 01 · File 01 · Sprint S3 |
| **Description** | Deactivates a node type. Cannot deactivate if org nodes of this type exist. Returns the updated node type with `is_active = false`. |
| **Errors** | `VALIDATION_ERROR` if nodes of this type exist |
| **PRD Ref** | §6.2 |

---

### `list_org_relationship_rules`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/org.rs` |
| **Input** | `structure_model_id: i32` |
| **Output** | `AppResult<Vec<OrgRelationshipRule>>` → `OrgRelationshipRule[]` |
| **TS Type** | `OrgRelationshipRule` in `shared/ipc-types.ts` |
| **Auth required** | Yes + `org.view` |
| **AppState fields** | `db` (read), `session` (read) |
| **TS Service** | `org-service.ts::listOrgRelationshipRules` |
| **Phase** | Phase 2 · Sub-phase 01 · File 01 · Sprint S3 |
| **Description** | Returns all relationship rules for a structure model with JOINed parent/child type labels for display. Ordered by parent label then child label. |
| **PRD Ref** | §6.2 |

---

### `create_org_relationship_rule`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/org.rs` |
| **Input** | `CreateRelationshipRulePayload { structure_model_id, parent_type_id, child_type_id, min_children?, max_children? }` |
| **Output** | `AppResult<OrgRelationshipRule>` → `OrgRelationshipRule` |
| **TS Type** | `CreateRelationshipRulePayload`, `OrgRelationshipRule` in `shared/ipc-types.ts` |
| **Auth required** | Yes + `org.admin` (dangerous, step-up) |
| **AppState fields** | `db` (read + write), `session` (read) |
| **TS Service** | `org-service.ts::createOrgRelationshipRule` |
| **Phase** | Phase 2 · Sub-phase 01 · File 01 · Sprint S3 |
| **Description** | Creates a relationship rule in a draft model defining which node types can be children of which parent types. Prevents duplicate parent-child combinations. |
| **Errors** | `VALIDATION_ERROR` if model not draft or rule already exists |
| **PRD Ref** | §6.2 |

---

### `delete_org_relationship_rule`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/org.rs` |
| **Input** | `rule_id: i32` |
| **Output** | `AppResult<()>` → `null` |
| **TS Type** | — |
| **Auth required** | Yes + `org.admin` (dangerous, step-up) |
| **AppState fields** | `db` (read + write), `session` (read) |
| **TS Service** | `org-service.ts::deleteOrgRelationshipRule` |
| **Phase** | Phase 2 · Sub-phase 01 · File 01 · Sprint S3 |
| **Description** | Deletes a relationship rule from a draft model. Rules in published or superseded models cannot be deleted. |
| **Errors** | `NOT_FOUND`, `VALIDATION_ERROR` if model not draft |
| **PRD Ref** | §6.2 |

---

### `get_mobile_device_security`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/mobile.rs` |
| **Input** | None |
| **Output** | `AppResult<MobileDeviceSecurity>` → `{ platform, screen_lock_required, screen_lock_present }` (no secret) |
| **TS Type** | local to `src/mobile/services/device-security.ts` |
| **Auth required** | No (checked before activation; on desktop it answers `platform: desktop`, no screen lock required) |
| **AppState fields** | None |
| **TS Service** | `src/mobile/services/device-security.ts` |
| **Phase** | Mobile step 0 (Android field app proof) |
| **Description** | Lets the Android field app refuse to start without a screen lock, before any secret is asked of the Keystore. Returns no secret. |

---

### `get_last_startup_event`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/mobile.rs` |
| **Input** | None |
| **Output** | `Option<StartupEvent>` (the last `startup_event` already emitted to this webview) |
| **TS Type** | `StartupEvent` |
| **Auth required** | No (same content the webview already receives as the `startup_event` event) |
| **AppState fields** | None (process memory in `startup.rs`) |
| **TS Service** | `src/mobile/hooks/use-startup.ts` |
| **Phase** | Mobile step 0 (Android field app proof) |
| **Description** | The phone's webview loads after the engine has started; this returns the startup event it missed. |

---

### `redeem_mobile_enrolment`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/phone_enrolment.rs` (module `commands::product_license::phone_enrolment`) |
| **Input** | `input: { qr_payload?: string, code?: string }` (exactly one; `Debug` hides both) |
| **Output** | `AppResult<MobileEnrolmentRedeemed>` → `{ tenant_id, company_display_name, person_sync_id, person_label, site_sync_id, site_label, enrolled_at }` (no token, no code, no device token) |
| **TS Type** | local to `src/mobile/services/enrolment.ts` |
| **Auth required** | No (the phone is not activated yet). Android only: a desktop gets `ENROLMENT_DESKTOP_REFUSED` |
| **AppState fields** | `db` (read + write), `session` (read: licence caller) |
| **TS Service** | `src/mobile/services/enrolment.ts::redeemMobileEnrolment` |
| **Phase** | Mobile v0.9.3 (QR enrolment) |
| **Description** | Reads the QR strictly (`maintafox-enrol:1?s=…&t=…`, server must be this build's licence server) or normalises the typed code, then posts `/api/v1/mobile-enrolments/redeem` with the phone's own fingerprint, label, version and a `redeem_nonce` (32 random bytes, base64url) kept per secret in a device setting, so a retry of the same secret after a lost answer (or a restart) sends the same nonce and the server's replay completes it; the nonce is forgotten after success or a definitive refusal, never logged. Records the activation through the key entry's path, with the person/site binding and without a licence key. Only a phone in its first-run state. |
| **Errors** | `ENROLMENT_*` codes (see `ENROLMENT_ERROR_CODES`), with `status` / `server_code` params for server refusals |

---

### `get_phone_removal_status`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/mobile.rs` |
| **Input** | None |
| **Output** | `PhoneRemovalStatus` → `{ phase: none\|uploading\|waiting_to_upload\|blocked\|erasing\|done, kind: unbound\|removed\|revoked_unconfirmed\|revoked\|null, uploaded_count, uploaded_by_kind, dropped_count, dropped_by_kind, last_error, wipe_confirmed }` (`*_by_kind`: entity type or `media_files`; no secret) |
| **TS Type** | local to `src/mobile/services/enrolment.ts` |
| **Auth required** | No (the removal signs the user out) |
| **AppState fields** | `sync_worker` (read) |
| **TS Service** | `src/mobile/services/enrolment.ts::getPhoneRemovalStatus`; event `phone-removal-status` |
| **Phase** | Mobile v0.9.3 (QR enrolment) |
| **Description** | Where a removed, revoked or unbound phone stands in its upload-then-erase procedure (`sync::transport::removal`). Only `403 activation_revoked` with the server's marker (`wipe: "without_upload"`) erases without upload (`kind: revoked`); a plain `activation_revoked` locks the phone with its data kept (`phase: blocked`, `kind: revoked_unconfirmed`) until the server answers otherwise. |

---

### `get_role_dashboard_kpis`
| Field | Value |
|---|---|
| **Location** | `src-tauri/src/commands/role_dashboard.rs` (engine `src-tauri/src/analytics/role_dashboard.rs`) |
| **Input** | `filter: { period_days: 30 \| 90 \| 365, org_node_id: number \| null }` (other periods refused `GATE_ROLE_DASHBOARD_PERIOD_INVALID`) |
| **Output** | `AppResult<RoleDashboardKpis>` → `{ period_days, org_node_id, period_start, period_end, previous_start, reliability_window_days, work_mix_monthly, bad_actors, cost_split_monthly, wo_ageing, hse: { permits, safety_pm_overdue }, repeat_failures, inventory }`; every figure carries its current and previous value; a figure is `null` when the reader lacks its permission there |
| **TS Type** | `RoleDashboardKpis` (`shared/ipc-types.ts`) |
| **Auth required** | Yes + rep.view somewhere; a given `org_node_id` must be inside the reader's rep.view scope (`SCOPE_OUTSIDE_SITE`). Per figure: ot.view (work mix, ageing), ram.view (bad actors; cost needs fin.view at the equipment's site), fin.view (cost split), ptw.view (permits), pm.view (overdue safety PM), eq.view (repeat failures), inv.view plant-wide and all sites only (stock counts) — each read on the reader's own sites, never plant-wide for a site user |
| **AppState fields** | `db` (read), `session` (read), `permission_cache` (read) |
| **TS Service** | `src/services/role-dashboard-service.ts::getRoleDashboardKpis` |
| **Phase** | F4 PR 4 (Tableaux de bord) |
| **Description** | Read-only figures of the "Tableaux de bord" role tabs, KPI-068 to KPI-080 (`docs/engineering/KPI_CATALOG.md`): monthly work mix by nature, bad actors top 10, monthly cost split, open-OT ageing, HSE row, repeat-failure share, stock-count accuracy and self-approvals. Rates are pooled over the scope. |

---


### Local AI assistants (ADR-006)

Module `src-tauri/src/commands/ai.rs`; TS service `src/services/ai-service.ts`. State: `AiRuntime`
(managed next to `AppState`: engine, transfer slot, chats in progress) and `db` for the audit and the
reused read commands. Files under `<app data>/ai`. Optional feature: with no model installed nothing
changes. The window never calls the local engine (127.0.0.1, random key); everything goes through
these commands.

| Command | Input | Output | Auth | Description |
|---|---|---|---|---|
| `ai_status` | None | `AiStatus { supported, totalRamGb, availableRamGb, engineBundled, recommendedModelId, installedModelId, enabled, ready, engine, transferRunning, models[] }` | Session | Hardware check, installed model, engine state (`off\|starting\|ready\|busy`) |
| `ai_download_model` | `modelId`, `onProgress: Channel<TransferEvent>` | `AiStatus` | `ia.manage` + step-up | Pinned URL, resumable (`Range`), size + SHA-256 check, audit `ai.model_installed`. Errors `AI_DOWNLOAD_*`, `AI_MODEL_CHECKSUM_MISMATCH`, `AI_TRANSFER_RUNNING` |
| `ai_import_model` | `modelId`, `filePath`, `onProgress` | `AiStatus` | `ia.manage` + step-up | Same checks from a file (USB key, offline site) |
| `ai_cancel_transfer` | None | `()` | `ia.manage` | Pauses a download (part kept) or stops an import |
| `ai_remove_model` | None | `AiStatus` | `ia.manage` + step-up | Stops the engine, deletes model and partial files, audit `ai.model_removed` |
| `ai_set_enabled` | `enabled` | `AiStatus` | `ia.manage` + step-up | Switches the assistants on or off on this PC, audit `ai.enabled`/`ai.disabled` |
| `ai_warm_up` | None | `()` | `ia.use` | Starts the engine ahead of the first question. Errors `AI_DISABLED`, `AI_NOT_INSTALLED`, `AI_ENGINE_MISSING`, `AI_LOW_MEMORY`, `AI_ENGINE_FAILED` |
| `ai_chat` | `request { requestId, persona: dalil\|marko, messages[], context: {kind: workOrder\|equipment, id} \| null }`, `onEvent: Channel<AiChatEvent>` | `AiChatOutcome { gate, answer, items[], cards[], cancelled }`; events `cards`, `item`, `partial`, `starting` | `ia.use` | Cards read through `get_wo` / `list_wo` / `list_assets` / `get_asset_by_id` / `get_asset_history_summary` with the caller's rights (attached record and codes typed in the question), topic check (fail closed), then typed lines (summary, finding, step, check, safety) forced by a grammar. Writes nothing |
| `ai_cancel_chat` | `requestId` | `()` | `ia.use` | Stops an answer being written |

---

### Internal messaging (migration 303)

Module `src-tauri/src/commands/messaging.rs`; TS service `src/services/messaging-service.ts`. State: `db`
and `session`. Every command needs a session; a person reads only the conversations they take part in
(`messaging::access`). Attachments are limited to 25 MB (`MSG_ATTACHMENT_TOO_LARGE`).

| Command | Input | Output | Auth | Description |
|---|---|---|---|---|
| `msg_list_threads` | `folder: inbox\|starred\|archived\|sent`, `search?`, `limit?` | `ThreadSummary[]` | `msg.use` | The caller's conversations in a folder |
| `msg_get_thread` | `threadId` | `ThreadDetail` | `msg.use` | Messages, participants and attachments of one conversation |
| `msg_create_thread` | `input: NewThreadInput` | `Sent` | `msg.use` | New conversation to people or groups, with optional record links |
| `msg_send_message` | `input: NewMessageInput` | `Sent` | `msg.use` | Reply in a conversation the caller takes part in |
| `msg_add_participants` | `threadId`, `recipients` | `number` (people added) | `msg.use` | Adds people or groups to a conversation |
| `msg_mark_thread` | `threadId`, `mark` | `()` | `msg.use` | Per-person marks: read, archive, unarchive, star, unstar, mute, unmute |
| `msg_unread_count` | None | `number` | `msg.use` | Unread conversations of the caller |
| `msg_pending_toasts` | `since_id?` | `{ watermark, items: [{ thread_id, subject, author_name, is_important }] }` | `msg.use` | New messages of others on this PC since the watermark (conversations the caller takes part in, not muted nor read, written in the last 7 days; never the text); without `since_id` only the watermark |
| `msg_show_toast` | `title`, `body` | `boolean` | `msg.use` | One OS toast worded by the window; `false` when the title is empty or the device cannot show it |
| `msg_search_recipients` | `query` | `RecipientOption[]` | `msg.use` | People and groups, by label |
| `msg_search_link_targets` | `query`, `kinds?` | `RecordCard[]` | `msg.use` | Records a message can link to (work orders, requests, equipment, permits, PM plans, library documents), limited to what the caller may see |
| `msg_list_categories` | None | `MessageCategoryOption[]` | `msg.use` | Message categories from the reference data |
| `msg_add_attachment` | `messageId`, `fileName`, `mimeType`, `fileBytes` | `AttachmentView` | `msg.use` | Author only; stored in the attachment folder, synced |
| `msg_read_attachment` | `attachmentId` | `AttachmentFile` | `msg.use` | Only for a conversation the caller takes part in |
| `msg_list_groups` | None | `MessagingGroup[]` | `msg.manage` | Messaging groups, active and inactive |
| `msg_save_group` | `input: SaveGroupInput` | `number` (group id) | `msg.manage` | Create or edit; name unique in any letter case; members audited by label |
| `msg_set_group_active` | `groupId`, `expectedRowVersion`, `active` | `()` | `msg.manage` | Activate or deactivate (optimistic row version) |
| `msg_get_retention` | None | `RetentionSetting` | `msg.manage` | Retention period in years |
| `msg_preview_retention` | `years` | `RetentionPreview` | `msg.manage` | What a new period would erase, nothing changed |
| `msg_set_retention` | `years` | `RetentionSetting` | `msg.manage` + step-up | Changes the period; audited |

### Added in 0.9.4 and 0.9.5

Commands registered in `generate_handler!` after version 0.9.3 that had no entry. Auth "Session" means a
signed-in person; a right named after it is checked by the command. "At the site" means the right is
checked on the site of the record.

#### Company logo

Module `src-tauri/src/commands/settings.rs`; TS service `src/services/company-logo-service.ts`; stored as the tenant setting `company.logo`.

| Command | Input | Output | Auth | Since | Description |
|---|---|---|---|---|---|
| `get_company_logo` | None | `Option<CompanyLogo>` | Session | 0.9.5 | The company logo for the side menu and printed documents; nothing when none is set |
| `set_company_logo` | `logo: Option<CompanyLogoInput>` | `()` | `adm.settings` | 0.9.5 | Sets, replaces or (`null`) removes the logo |

#### First steps, sign-in and phone

Modules `commands/home.rs`, `commands/auth.rs`, `commands/notifications.rs`; TS `home-service.ts`, `src/mobile/services/own-password.ts`, `src/mobile/lib/phone-notify.ts`.

| Command | Input | Output | Auth | Since | Description |
|---|---|---|---|---|---|
| `get_first_steps` | None | `FirstSteps` | Session; the list is filled only with `org.manage` on the whole plant, each step by its own right | 0.9.5 | Which steps of a new plant are done, read from its records |
| `check_password_change_connection` | None | `ServerReach` | Signed in and still required to change the password | 0.9.5 | Whether the change of a temporary password can reach the server now; changes nothing |
| `get_own_key_state` | None | `OwnKeyState` | Signed in (also before the password is changed); own state only | 0.9.5 | Whether the server accepted the person's signing key on this device; never the key |
| `set_phone_order_notice_texts` | `texts: NoticeTexts` | `()` | Session | 0.9.5 | The phone page gives the words of its language for the new-order notification |

#### Preventive maintenance checks

Module `commands/pm.rs`; TS service `src/services/pm-service.ts`.

| Command | Input | Output | Auth | Since | Description |
|---|---|---|---|---|---|
| `check_pm_plan_approval` | `planId` | `()` | `pm.approve` at the plan's site | 0.9.5 | Whether this person may approve the plan now (four-eyes); read only, the approval checks again |
| `check_pm_version_publish` | `versionId` | `()` | `pm.edit` at the plan's site | 0.9.5 | Same for publishing a version |

#### Work orders

Modules `commands/wo.rs`, `commands/qualification.rs`, `commands/finance.rs`; TS `wo-service.ts`, `wo-closeout-service.ts`, `qualification-gate-service.ts`, `finance-cost-service.ts`, `src/mobile/screens/wo/MyTimeSection.tsx`.

| Command | Input | Output | Auth | Since | Description |
|---|---|---|---|---|---|
| `correct_labor` | `intervenerId`, `startedAt`, `endedAt?` | `WoIntervener` | `ot.edit` at the site + own labour entry | 0.9.5 | A person corrects the start and end of their own time entry |
| `complete_closed_wo_coding` | `input: PostCloseCodingInput` | `PostCloseCodingSaved` | `ot.edit` at the site | 0.9.5 | Completes the failure coding of a closed failure order; audited before and after |
| `list_refused_wo_changes` | None | `RefusedChange[]` | Session; own changes only | 0.9.5 | Starts, resumes, pauses and finishes of this person that the server did not accept |
| `mark_refused_wo_change_read` | `id` | `()` | Session; own changes only | 0.9.5 | Marks one of them as read |
| `get_wo_start_qualifications` | `woId` | `WoStartQualifications` | `ot.view` + `trn.certify` | 0.9.5 | Assignee and crew as the start of the order will judge their qualifications |
| `get_late_wo_cost_summary` | None | `LateCostSummary` | `fin.view` | 0.9.4 | What the Finance cost catch-up would do now on this PC: settled orders to book, orders waiting for synchronisation, received cost documents not yet tied to an order |

#### Local AI assistants (additions)

Modules `commands/ai.rs`, `commands/ai_history.rs`; TS `ai-service.ts`, `ai-history-service.ts`. The failure-coding proposal is switched off in the 0.9.5 screens.

| Command | Input | Output | Auth | Since | Description |
|---|---|---|---|---|---|
| `ai_assist` | `request: AiAssistRequest` | `AiAssistOutcome` | `ia.use` | 0.9.4 | Works on a text the person wrote; saves nothing |
| `ai_structure_wo` | `request: AiStructureWoRequest` | `AiStructureOutcome` | `ia.use` + `ot.view` on the order | 0.9.5 | Proposes failure coding from the order's text, reference values only; saves nothing |
| `ai_note_accepted_coding` | `woId`, `fields` | `()` | `ia.use` + `ot.edit` on the order | 0.9.5 | Records which saved values were kept suggestions |
| `ai_list_history_to_structure` | `equipmentId` | `HistoryQueue` | `ia.use` + `eq.view` at the site (order lines: `ot.view`) | 0.9.5 | Uncoded failure lines of one machine |
| `ai_propose_history_coding` | `request: AiProposeHistoryCodingRequest` | `AiStructureOutcome` | `ia.use` + `eq.view` at the site (order lines: `ot.view`) | 0.9.5 | Proposes the coding of one line; saves nothing |

#### Reliability studies

Module `commands/reliability_study.rs`; TS `reliability-study-service.ts`, `reliability-model-service.ts`.

| Command | Input | Output | Auth | Since | Description |
|---|---|---|---|---|---|
| `compute_reliability_spares` | `input: SparesInput` | `SparesResult` | `ram.view` | 0.9.4 | Spare-part quantity; computed, not saved |
| `compute_reliability_sif` | `input: SifInput` | `SifResult` | `ram.view` | 0.9.4 | Safety instrumented function; computed, not saved |
| `get_reliability_study_life_diagnostics` | `studyId` | `LifeDiagnostics` | `ram.view` | 0.9.4 | Checks on the life data of a study |
| `get_reliability_study_report` | `studyId` | `StudyReport` | `ram.view` | 0.9.4 | The study report |
| `validate_reliability_study` | `studyId`, `expectedRowVersion`, `note?` | `StudyRevision` | `ram.manage` | 0.9.4 | Validates the study as a frozen revision |
| `open_reliability_study_revision` | `studyId`, `expectedRowVersion` | `ReliabilityStudy` | `ram.manage` | 0.9.4 | Opens the next revision |
| `list_reliability_study_revisions` | `studyId` | `StudyRevision[]` | `ram.view` | 0.9.4 | Revisions of a study |
| `get_reliability_study_revision` | `revisionId` | `StudyRevisionReport` | `ram.view` | 0.9.4 | One frozen revision |
| `check_reliability_study_revision` | `revisionId` | `boolean` or nothing | `ram.view` | 0.9.4 | Whether a revision still matches the study |
| `evaluate_reliability_availability_markov` | `input: MarkovModelSpec` | `MarkovModelResult` | `ram.view` | 0.9.5 | Markov availability model; computed, not saved |
| `simulate_reliability_redundancy` | `input: PetriModelSpec` | `PetriResult` | `ram.view` | 0.9.5 | Redundancy simulation; computed, not saved |
| `save_reliability_study_availability_models` | `input: SaveAvailabilityModelsInput` | `SystemModel` | `ram.analyze` | 0.9.5 | Saves or removes the Markov and Petri models of a study |
| `save_reliability_study_sif` | `input: SaveStudySifInput` | `SystemModel` | `ram.analyze` | 0.9.5 | Computes and saves, or removes, the safety function of a study |

---

## Command Summary

| Command | Rust handler | Auth required | AppState fields used | TypeScript service |
|---------|-------------|--------------|---------------------|-----------------|
| `health_check` | `commands::health_check` | No | `config` (read) | `app.service.ts::healthCheck` |
| `get_app_info` | `commands::app::get_app_info` | No | `config` (read) | `app.service.ts::getAppInfo` |
| `get_task_status` | `commands::app::get_task_status` | No | `tasks` (read) | `app.service.ts::getTaskStatus` |
| `shutdown_app` | `commands::app::shutdown_app` | No | `tasks` (shutdown) | `invoke("shutdown_app")` |
| `get_mobile_device_security` | `commands::mobile::get_mobile_device_security` | No | — | `src/mobile/services/device-security.ts` |
| `get_last_startup_event` | `commands::mobile::get_last_startup_event` | No | — | `src/mobile/hooks/use-startup.ts` |
| `redeem_mobile_enrolment` | `commands::product_license::phone_enrolment::redeem_mobile_enrolment` | No | `db` (read + write), `session` (read) | `src/mobile/services/enrolment.ts` |
| `get_phone_removal_status` | `commands::mobile::get_phone_removal_status` | No | `sync_worker` (read) | `src/mobile/services/enrolment.ts` |
| `list_lookup_domains` | `commands::lookup::list_lookup_domains` | No | `db` (read) | `lookup-service.ts::listLookupDomains` |
| `get_lookup_values` | `commands::lookup::get_lookup_values` | No | `db` (read) | `lookup-service.ts::getLookupValues` |
| `get_lookup_value_by_id` | `commands::lookup::get_lookup_value_by_id` | No | `db` (read) | `lookup-service.ts::getLookupValueById` |
| `run_integrity_check` | `commands::diagnostics::run_integrity_check` | No | `db` (read) | `diagnostics-service.ts::runIntegrityCheck` |
| `repair_seed_data` | `commands::diagnostics::repair_seed_data` | No | `db` (read + write) | `diagnostics-service.ts::repairSeedData` |
| `login` | `commands::auth::login` | No | `db` (read + write), `session` (write) | `auth-service.ts::login` |
| `logout` | `commands::auth::logout` | No | `session` (write) | `auth-service.ts::logout` |
| `get_session_info` | `commands::auth::get_session_info` | No | `session` (read) | `auth-service.ts::getSessionInfo` |
| `get_device_trust_status` | `commands::auth::get_device_trust_status` | Yes | `db` (read), `session` (read) | `auth-service.ts::getDeviceTrustStatus` |
| `revoke_device_trust` | `commands::auth::revoke_device_trust` | Yes + adm.users | `db` (read + write), `session` (read) | `auth-service.ts::revokeDeviceTrust` |
| `get_my_permissions` | `commands::rbac::get_my_permissions` | Yes | `db` (read), `session` (read) | `rbac-service.ts::getMyPermissions` |
| `verify_step_up` | `commands::rbac::verify_step_up` | Yes | `db` (read), `session` (read + write) | `rbac-service.ts::verifyStepUp` |
| `get_locale_preference` | `commands::locale::get_locale_preference` | No | `db` (read) | `locale-service.ts::getLocalePreference` |
| `set_locale_preference` | `commands::locale::set_locale_preference` | Yes | `db` (read + write), `session` (read) | `locale-service.ts::setLocalePreference` |
| `list_org_structure_models` | `commands::org::list_org_structure_models` | Yes + org.view | `db` (read), `session` (read) | `org-service.ts::listOrgStructureModels` |
| `get_active_org_structure_model` | `commands::org::get_active_org_structure_model` | Yes + org.view | `db` (read), `session` (read) | `org-service.ts::getActiveOrgStructureModel` |
| `create_org_structure_model` | `commands::org::create_org_structure_model` | Yes + org.admin | `db` (read + write), `session` (read) | `org-service.ts::createOrgStructureModel` |
| `publish_org_structure_model` | `commands::org::publish_org_structure_model` | Yes + org.admin | `db` (read + write), `session` (read) | `org-service.ts::publishOrgStructureModel` |
| `archive_org_structure_model` | `commands::org::archive_org_structure_model` | Yes + org.admin | `db` (read + write), `session` (read) | `org-service.ts::archiveOrgStructureModel` |
| `list_org_node_types` | `commands::org::list_org_node_types` | Yes + org.view | `db` (read), `session` (read) | `org-service.ts::listOrgNodeTypes` |
| `create_org_node_type` | `commands::org::create_org_node_type` | Yes + org.admin | `db` (read + write), `session` (read) | `org-service.ts::createOrgNodeType` |
| `deactivate_org_node_type` | `commands::org::deactivate_org_node_type` | Yes + org.admin | `db` (read + write), `session` (read) | `org-service.ts::deactivateOrgNodeType` |
| `list_org_relationship_rules` | `commands::org::list_org_relationship_rules` | Yes + org.view | `db` (read), `session` (read) | `org-service.ts::listOrgRelationshipRules` |
| `create_org_relationship_rule` | `commands::org::create_org_relationship_rule` | Yes + org.admin | `db` (read + write), `session` (read) | `org-service.ts::createOrgRelationshipRule` |
| `delete_org_relationship_rule` | `commands::org::delete_org_relationship_rule` | Yes + org.admin | `db` (read + write), `session` (read) | `org-service.ts::deleteOrgRelationshipRule` |
| `list_di` | `commands::di::list_di` | Yes + di.view | `db` (read), `session` (read) | `di-service.ts::listDis` |
| `get_di` | `commands::di::get_di` | Yes + di.view | `db` (read), `session` (read) | `di-service.ts::getDi` |
| `create_di` | `commands::di::create_di` | Yes + di.create | `db` (read + write), `session` (read) | `di-service.ts::createDi` |
| `update_di_draft` | `commands::di::update_di_draft` | Yes + di.create | `db` (read + write), `session` (read) | `di-service.ts::updateDiDraft` |
| `screen_di` | `commands::di::screen_di` | Yes + di.review | `db` (read + write), `session` (read) | `di-review-service.ts::screenDi` |
| `return_di` | `commands::di::return_di` | Yes + di.review | `db` (read + write), `session` (read) | `di-review-service.ts::returnDi` |
| `reject_di` | `commands::di::reject_di` | Yes + di.review | `db` (read + write), `session` (read) | `di-review-service.ts::rejectDi` |
| `approve_di` | `commands::di::approve_di` | Yes + di.approve + step-up | `db` (read + write), `session` (read) | `di-review-service.ts::approveDi` |
| `defer_di` | `commands::di::defer_di` | Yes + di.approve | `db` (read + write), `session` (read) | `di-review-service.ts::deferDi` |
| `reactivate_di` | `commands::di::reactivate_di` | Yes + di.approve | `db` (read + write), `session` (read) | `di-review-service.ts::reactivateDi` |
| `get_di_review_events` | `commands::di::get_di_review_events` | Yes + di.view | `db` (read), `session` (read) | `di-review-service.ts::getDiReviewEvents` |
| `upload_di_attachment` | `commands::di::upload_di_attachment` | Yes + di.create | `db` (read + write), `session` (read) | `di-attachment-service.ts::uploadDiAttachment` |
| `list_di_attachments` | `commands::di::list_di_attachments` | Yes + di.view | `db` (read), `session` (read) | `di-attachment-service.ts::listDiAttachments` |
| `delete_di_attachment` | `commands::di::delete_di_attachment` | Yes + di.create | `db` (read + write), `session` (read) | `di-attachment-service.ts::deleteDiAttachment` |
| `convert_di_to_wo` | `commands::di::convert_di_to_wo` | Yes + di.convert + step-up | `db` (read + write), `session` (read) | `di-conversion-service.ts::convertDiToWo` |
| `get_sla_status` | `commands::di::get_sla_status` | Yes + di.view | `db` (read), `session` (read) | `di-conversion-service.ts::getSlaStatus` |
| `list_sla_rules` | `commands::di::list_sla_rules` | Yes + di.view | `db` (read), `session` (read) | `di-conversion-service.ts::listSlaRules` |
| `update_sla_rule` | `commands::di::update_sla_rule` | Yes + di.admin | `db` (read + write), `session` (read) | `di-conversion-service.ts::updateSlaRule` |
| `list_di_change_events` | `commands::di::list_di_change_events` | Yes + di.view | `db` (read), `session` (read) | `di-audit-service.ts::listDiChangeEvents` |
| `list_all_di_change_events` | `commands::di::list_all_di_change_events` | Yes + di.admin | `db` (read), `session` (read) | `di-audit-service.ts::listAllDiChangeEvents` |
| `set_work_order_failure_flag` | `commands::wo::set_work_order_failure_flag` | Yes + ot.edit (at the work order's site) | `db` (read + write), `session` (read) | `wo-service.ts::setWorkOrderFailureFlag` — "vraie panne" of an open corrective work order (`{ wo_id, is_failure, expected_row_version }` → `WorkOrder`); refused once closed/cancelled or when not corrective; audited `failure_flag_changed` (F4, migration 304) |
| `get_role_dashboard_kpis` | `commands::role_dashboard::get_role_dashboard_kpis` | Yes + rep.view (each figure on its own permission's sites) | `db` (read), `session` (read), `permission_cache` (read) | `role-dashboard-service.ts::getRoleDashboardKpis` |
| `preview_permit_requirement` | `commands::permit::preview_permit_requirement` | Yes + eq.view (+ ot.view at its site for a draft) | `db` (read), `session` (read) | `permit-service.ts::previewPermitRequirement` — the permits the plant's published rules would require of an order, a draft once saved, or an equipment being filled in; writes nothing, decides nothing |
| `list_breakdown_stops` | `commands::home::list_breakdown_stops` | Yes + eq.view (the order named only with ot.view) | `db` (read), `session` (read) | `asset-search-service.ts::listBreakdownStops` — the machines a breakdown order keeps stopped, as the first page counts them |

## Rules

1. Auth-required commands must validate the session before accessing any app data. Sub-phase 04 adds the `require_session!()` macro enforced at the top of each guarded handler.
2. Commands must NEVER return database entity objects directly. Always define a dedicated response struct.
3. All new IPC commands must be added here before they are merged to develop.

---

*Add new commands above the Rules section in the order they are implemented.*
*Do not remove entries for deprecated commands — mark them Deprecated with the replacing command.*
