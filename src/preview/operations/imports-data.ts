// DESIGN PREVIEW ONLY (never built into the app): stand-in answers for the import wizards
// (equipment import, data imports, reference-value import, personnel import). The batches change
// status like the engine's (staged -> validated -> applied) so every step of a wizard can be reached.
import type { Answers } from "@/mobile/preview/fake-engine";

const NOW = new Date().toISOString();
type Args = Record<string, unknown> | undefined;

// ── Equipment import ─────────────────────────────────────────────────────────

const ASSET_ROWS = [
  ["P-101", "Pompe de charge P-101", "valid", "create", []],
  ["P-102", "Pompe de charge P-102", "valid", "update", []],
  [
    "C-201",
    "Compresseur C-201",
    "warning",
    "create",
    [{ category: "reference", severity: "warning", message: "Famille inconnue, valeur ignorée" }],
  ],
  [
    "M-305",
    "Moteur M-305",
    "error",
    "skip",
    [{ category: "duplicate", severity: "error", message: "Code déjà utilisé dans le fichier" }],
  ],
  ["V-410", "Vanne V-410", "valid", "create", []],
] as const;

function assetBatch(status: string) {
  return {
    id: 41,
    source_filename: "equipements-atelier.csv",
    source_sha256: "a".repeat(64),
    initiated_by_id: 7,
    status,
    total_rows: ASSET_ROWS.length,
    valid_rows: 3,
    warning_rows: 1,
    error_rows: 1,
    created_at: NOW,
    updated_at: NOW,
  };
}

let assetStatus = "staged";

const assetAnswers: Answers = {
  create_asset_import_batch: () => {
    assetStatus = "staged";
    return assetBatch(assetStatus);
  },
  validate_asset_import_batch: () => {
    assetStatus = "validated";
    return assetBatch(assetStatus);
  },
  get_asset_import_preview: () => ({
    batch: assetBatch(assetStatus),
    rows: ASSET_ROWS.map(([code, , status, action, messages], i) => ({
      id: 400 + i,
      row_no: i + 1,
      normalized_asset_code: code,
      normalized_external_key: `import:${code}`,
      validation_status: status,
      validation_messages: messages,
      proposed_action: action === "skip" ? null : action,
      raw_json: "{}",
    })),
  }),
  apply_asset_import_batch: () => {
    assetStatus = "applied";
    return { batch: assetBatch("applied"), created: 2, updated: 1, skipped: 1, errored: 1 };
  },
};

// ── Data imports (/imports) ──────────────────────────────────────────────────

const BULK_ENTITIES = [
  {
    code: "org_nodes",
    label: "Organisation",
    order: 1,
    needs: "Les types de nœuds sont déjà définis.",
    columns: [
      { key: "code", header: "code", required: true, hint: "Code unique du nœud" },
      { key: "name", header: "nom", required: true, hint: "Désignation affichée" },
      { key: "parent", header: "parent", required: false, hint: "Code du nœud parent" },
      { key: "type", header: "type", required: true, hint: "Type de nœud (site, zone, unité)" },
    ],
  },
  {
    code: "suppliers",
    label: "Fournisseurs",
    order: 2,
    needs: "Aucun prérequis.",
    columns: [
      { key: "code", header: "code", required: true, hint: "Code unique du fournisseur" },
      { key: "name", header: "nom", required: true, hint: "Raison sociale" },
      { key: "email", header: "courriel", required: false, hint: "Adresse de contact" },
    ],
  },
  {
    code: "locations",
    label: "Emplacements",
    order: 3,
    needs: "Les magasins doivent exister.",
    columns: [
      { key: "code", header: "code", required: true, hint: "Code de l'emplacement" },
      { key: "warehouse", header: "magasin", required: true, hint: "Code du magasin" },
    ],
  },
];

function bulkBatch(status: string) {
  return {
    id: 52,
    entity: "org_nodes",
    source_filename: "organisation.csv",
    status,
    total_rows: 4,
    valid_rows: 2,
    warning_rows: 1,
    error_rows: 1,
    ignored_columns: ["commentaire"],
    created_at: NOW,
  };
}

let bulkStatus = "validated";

const BULK_ROWS = [
  {
    row_no: 1,
    status: "ok",
    action: "create",
    raw: { code: "USINE", name: "Usine de Blida", parent: "", type: "site" },
    messages: [],
  },
  {
    row_no: 2,
    status: "ok",
    action: "update",
    raw: { code: "ZONE-A", name: "Zone A", parent: "USINE", type: "zone" },
    messages: [],
  },
  {
    row_no: 3,
    status: "warning",
    action: "create",
    raw: { code: "ZONE-B", name: "Zone B", parent: "USINE", type: "zone" },
    messages: [
      { severity: "warning", code: "name_close", message: "Désignation proche de « Zone A »" },
    ],
  },
  {
    row_no: 4,
    status: "error",
    action: "skip",
    raw: { code: "UNITE-9", name: "Unité 9", parent: "ZONE-Z", type: "unité" },
    messages: [
      { severity: "error", code: "parent_missing", message: "Le parent ZONE-Z n'existe pas" },
    ],
  },
];

const bulkAnswers: Answers = {
  list_bulk_import_entities: () => BULK_ENTITIES,
  create_bulk_import_batch: () => {
    bulkStatus = "validated";
    return bulkBatch(bulkStatus);
  },
  get_bulk_import_preview: () => ({
    batch: bulkBatch(bulkStatus),
    rows: BULK_ROWS.map((r) =>
      bulkStatus === "applied"
        ? { ...r, apply_status: r.status === "error" ? "skipped" : "created", apply_message: null }
        : { ...r, apply_status: null, apply_message: null },
    ),
  }),
  apply_bulk_import_batch: () => {
    bulkStatus = "applied";
    return { batch: bulkBatch("applied"), created: 2, updated: 1, skipped: 1, failed: 0 };
  },
  get_bulk_import_template: () => ({ header: ["code", "nom", "parent", "type"], rows: [] }),
  export_bulk_import_data: () => ({ header: ["code", "nom", "parent", "type"], rows: [] }),
};

// ── Reference values import (dialog of /lookups) ─────────────────────────────

function refBatch(status: string) {
  return {
    id: 63,
    domain_id: 1,
    source_filename: "valeurs.csv",
    source_sha256: "b".repeat(64),
    status,
    total_rows: 4,
    valid_rows: 2,
    warning_rows: 1,
    error_rows: 1,
    initiated_by_id: 7,
    created_at: NOW,
    updated_at: NOW,
  };
}

let refStatus = "staged";

const REF_ROWS = [
  ["PUMP", "valid", "create", []],
  ["VALVE", "valid", "update", []],
  [
    "MOTOR",
    "warning",
    "create",
    [
      {
        category: "label",
        severity: "warning",
        code: "",
        params: {},
        message: "Libellé identique à une autre valeur",
      },
    ],
  ],
  [
    "",
    "error",
    null,
    [{ category: "code", severity: "error", code: "", params: {}, message: "Code manquant" }],
  ],
] as const;

const refAnswers: Answers = {
  create_ref_import_batch: () => refBatch("staged"),
  stage_ref_import_rows: () => refBatch("staged"),
  validate_ref_import_batch: () => {
    refStatus = "validated";
    return refBatch(refStatus);
  },
  get_ref_import_preview: () => ({
    batch: refBatch(refStatus),
    rows: REF_ROWS.map(([code, status, action, messages], i) => ({
      id: 600 + i,
      batch_id: 63,
      row_no: i + 1,
      raw_json: "{}",
      normalized_code: code === "" ? null : code,
      validation_status: status,
      messages,
      proposed_action: action,
    })),
  }),
  apply_ref_import_batch: () => {
    refStatus = "staged";
    return { batch: refBatch("applied"), created: 2, updated: 1, skipped: 1, errored: 0 };
  },
};

// ── Personnel import ─────────────────────────────────────────────────────────

function personnelBatch(status: string) {
  return {
    id: 74,
    source_filename: "personnel.xlsx",
    source_sha256: "c".repeat(64),
    source_kind: "xlsx",
    mode: "create_and_update",
    status,
    total_rows: 3,
    valid_rows: 2,
    warning_rows: 0,
    error_rows: 1,
    initiated_by_id: 7,
    created_at: NOW,
    updated_at: NOW,
  };
}

let personnelStatus = "validated";

const PERSONNEL_ROWS = [
  ["EMP-0141", "HR-9001", "valid", "create", []],
  ["EMP-0098", "HR-4410", "valid", "update", []],
  [
    "EMP-0207",
    null,
    "error",
    null,
    [
      {
        category: "employee_code",
        severity: "error",
        code: "",
        params: {},
        message: "Matricule déjà utilisé",
      },
    ],
  ],
] as const;

const personnelAnswers: Answers = {
  create_personnel_import_batch: () => {
    personnelStatus = "validated";
    return personnelBatch(personnelStatus);
  },
  get_personnel_import_preview: () => ({
    batch: personnelBatch(personnelStatus),
    rows: PERSONNEL_ROWS.map(([code, ext, status, action, messages], i) => ({
      id: 700 + i,
      row_no: i + 1,
      employee_code: code,
      hr_external_id: ext,
      target_personnel_id: null,
      target_row_version: null,
      validation_status: status,
      messages,
      proposed_action: action,
      raw_json: "{}",
    })),
  }),
  apply_personnel_import_batch: () => {
    personnelStatus = "applied";
    return {
      batch: personnelBatch("applied"),
      created: 1,
      updated: 1,
      skipped: 1,
      protected_ignored: 0,
    };
  },
};

// ── Roles import / export ────────────────────────────────────────────────────

const roleAnswers: Answers = {
  export_role_model: (args: Args) => ({ roles: [], exported_ids: args?.["roleIds"] ?? [] }),
  import_role_model: () => ({ imported_count: 1, skipped: [] }),
};

export const IMPORTS_ANSWERS: Answers = {
  ...assetAnswers,
  ...bulkAnswers,
  ...refAnswers,
  ...personnelAnswers,
  ...roleAnswers,
};
