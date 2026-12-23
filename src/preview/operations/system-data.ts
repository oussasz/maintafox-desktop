// DESIGN PREVIEW ONLY (never built into the app): stand-in answers for the boot, lock and
// support screens (forced-removal gate, support bundle dialog).
import type { Answers } from "@/mobile/preview/fake-engine";

const APP_INFO = {
  app_version: "1.14.2",
  os_name: "Windows",
  os_version: "11 23H2",
  arch: "x86_64",
  db_schema_version: 142,
  active_locale: "fr",
  sync_status: "synced",
  uptime_seconds: 5400,
};

function isolation(id: number, point: string, by: string, reason: string) {
  return {
    id,
    entity_sync_id: `iso-${id}`,
    permit_id: 30 + id,
    isolation_point: point,
    energy_type: "",
    isolation_method: "",
    energy_type_id: null,
    energy_type_code: null,
    energy_type_label: null,
    isolation_method_id: null,
    isolation_method_label: null,
    mapping_review_required: false,
    lock_number: `CAD-0${id}`,
    applied_by_id: 7,
    verified_by_id: 8,
    applied_at: "2026-12-08T07:10:00Z",
    verified_at: "2026-12-08T07:25:00Z",
    zero_energy_note: null,
    removal_verified_at: null,
    removal_verified_by_id: null,
    row_version: 3,
    applied_by_name: "Brahimi O.",
    verified_by_name: "Saidi K.",
    removal_verified_by_name: null,
    cancelled_at: null,
    cancelled_by_id: null,
    cancelled_by_name: null,
    removed_by_id: 9,
    removed_by_name: by,
    removed_at: "2026-12-10T16:40:00Z",
    forced_removal: true,
    forced_authorized_by_id: 9,
    forced_authorized_by_name: by,
    forced_reason: reason,
    forced_worker_absent: true,
    forced_contact_attempts: [],
    informed_by_id: null,
    informed_by_name: null,
    informed_at: null,
    informed_method: null,
    informed_in_app: false,
    removal_unsettled: false,
  };
}

export const SYSTEM_ANSWERS: Answers = {
  get_diagnostics_info: () => APP_INFO,
  generate_support_bundle: () => ({
    generated_at: "2026-12-11T09:00:00Z",
    app_info: APP_INFO,
    log_lines: [],
    collection_warnings: ["Journal des synchronisations tronqué (500 lignes)."],
  }),
  upload_support_bundle: () => ({ bundle_id: "b-2041", status: "uploaded", ticket_id: "SUP-88" }),
  list_my_forced_lock_removals: () => [
    {
      isolation: isolation(
        1,
        "Sectionneur Q3, armoire pompe P-101",
        "Mansouri R.",
        "Chantier urgent",
      ),
      permit_id: 31,
      permit_code: "PTW-2026-0031",
      permit_status: "in_progress",
      equipment_label: "Pompe de charge P-101",
    },
    {
      isolation: isolation(2, "Vanne d'alimentation V-410", "Mansouri R.", "Fuite à isoler"),
      permit_id: 32,
      permit_code: "PTW-2026-0032",
      permit_status: "in_progress",
      equipment_label: null,
    },
  ],
};
