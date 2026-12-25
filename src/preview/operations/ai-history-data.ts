// Demo only (synthetic): the equipment's Historique tab with failures taken over from a former
// system, and the "À structurer" queue (OT structurer, part 2) with those records and closed work
// orders that are a real failure. The proposal is a fixed answer per line with the preview's
// reference values (failure modes 52xx, causes 142xx, mechanisms 152xx, detection 162xx, effects
// 172xx); the real one reads the plant's published values.

import { EQUIPMENT_ANSWERS } from "./equipment-data";

type Answer = (args?: Record<string, unknown>) => unknown;

const DAY = 24 * 60 * 60 * 1000;
function at(days: number, hour = 8): string {
  const d = new Date(Date.now() + days * DAY);
  d.setUTCHours(hour, 0, 0, 0);
  return d.toISOString();
}

interface DemoRecord {
  id: number;
  reference: string;
  ageDays: number;
  downtime: number | null;
  description: string;
  workDone: string;
  /** What the demo "AI" proposes: mode, detection, effect (reference value ids). */
  proposal: [number | null, number | null, number | null];
}

const RECORDS: DemoRecord[] = [
  {
    id: 9001,
    reference: "GMAO-2024-0412",
    ageDays: -64,
    downtime: 6,
    description:
      "Fuite d'huile au presse-étoupe côté accouplement, flaque sous la pompe à la ronde.",
    workDone: "Remplacement de la garniture mécanique et du joint, essai d'étanchéité 30 min.",
    proposal: [5206, 16202, 17202],
  },
  {
    id: 9002,
    reference: "GMAO-2024-0377",
    ageDays: -121,
    downtime: 14.5,
    description: "La pompe ne démarre pas, disjoncteur déclenché au départ moteur.",
    workDone: "Contrôle isolement moteur, remplacement du contacteur, redémarrage.",
    proposal: [5201, 16204, 17201],
  },
  {
    id: 9003,
    reference: "GMAO-2023-1190",
    ageDays: -233,
    downtime: 3,
    description: "Débit insuffisant signalé par le chef de quart.",
    workDone: "Nettoyage du filtre d'aspiration colmaté.",
    proposal: [5205, 16201, 17202],
  },
  {
    id: 9004,
    reference: "GMAO-2023-0954",
    ageDays: -301,
    downtime: null,
    description: "Vibrations anormales palier côté pompe.",
    workDone: "Remplacement du roulement, réalignement de l'accouplement.",
    proposal: [null, 16203, null],
  },
];

/** Closed corrective work orders without a failure mode (kind 2). */
interface DemoWorkOrder {
  id: number;
  code: string;
  ageDays: number;
  downtime: number | null;
  description: string;
  workDone: string;
  writtenCause: string | null;
  /** mode, cause, mechanism, detection, effect (cause and mechanism only from a written cause). */
  proposal: [number | null, number | null, number | null, number | null, number | null];
}

const WORK_ORDERS: DemoWorkOrder[] = [
  {
    id: 9001,
    code: "OT-2026-0318",
    ageDays: -21,
    downtime: 4,
    description: "Bruit métallique et échauffement du palier côté moteur, arrêt par le rondier.",
    workDone: "Remplacement du roulement 6310, graissage, contrôle vibratoire après redémarrage.",
    writtenCause: "Graissage du palier non fait depuis plusieurs mois.",
    proposal: [5203, 14203, 15201, 16202, 17201],
  },
  {
    id: 9102,
    code: "OT-2026-0247",
    ageDays: -40,
    downtime: 2,
    description: "Pompe en défaut thermique au démarrage.",
    workDone: "Réarmement du relais thermique, contrôle de l'intensité absorbée.",
    writtenCause: null,
    proposal: [5201, null, null, 16204, 17202],
  },
];

const coded = new Set<number>();
const codedWos = new Set<number>();

function line(r: DemoRecord) {
  return {
    kind: "historyRecord",
    recordId: r.id,
    reference: r.reference,
    rowVersion: 1,
    startedAt: at(r.ageDays, 7),
    endedAt: at(r.ageDays, 12),
    natureLabel: "Corrective",
    description: r.description,
    workDone: r.workDone,
    writtenCause: null,
    causeNotDetermined: false,
    downtimeHours: r.downtime,
    failureCauseId: null,
    failureMechanismId: null,
    detectionMethodId: null,
    failureEffectId: null,
  };
}

function woLine(w: DemoWorkOrder) {
  return {
    kind: "workOrder",
    recordId: w.id,
    reference: w.code,
    rowVersion: 7,
    startedAt: at(w.ageDays, 6),
    endedAt: at(w.ageDays, 15),
    natureLabel: "Corrective",
    description: w.description,
    workDone: w.workDone,
    writtenCause: w.writtenCause,
    causeNotDetermined: false,
    downtimeHours: w.downtime,
    failureCauseId: null,
    failureMechanismId: null,
    detectionMethodId: null,
    failureEffectId: null,
  };
}

function historyEvent(r: DemoRecord, assetId: number) {
  return {
    id: `history:${r.id}`,
    asset_id: assetId,
    event_type: "history_imported",
    occurred_at: at(r.ageDays, 12),
    title: `Imported history ${r.reference}`,
    description: r.description,
    actor_label: null,
    duration_minutes: r.downtime == null ? null : Math.round(r.downtime * 60),
    status_label: null,
    metadata: {
      source: "history_import",
      started_at: at(r.ageDays, 7),
      is_failure: true,
      row_version: coded.has(r.id) ? 2 : 1,
      failure_mode_id: null,
      failure_cause_id: null,
      failure_mechanism_id: null,
      detection_method_id: null,
      failure_effect_id: null,
      nature_label: "Corrective",
      work_done: r.workDone,
      total_cost: 0,
    },
    ref: {
      entity_type: "history_record",
      entity_id: r.id,
      entity_code: r.reference,
      route_hint: null,
    },
  };
}

export const AI_HISTORY_ANSWERS: Record<string, Answer> = {
  // The equipment record page needs the demo equipment (the compliance demo answers "not found").
  get_asset_by_id: (args) => EQUIPMENT_ANSWERS["get_asset_by_id"]?.(args),
  get_asset_history_summary: (args) => ({
    asset_id: Number(args?.["assetId"] ?? 1),
    created_at: at(-900),
    commissioned_at: at(-880),
    age_days: 880,
    wo_count: 14,
    pm_count: 9,
    failure_count: 4,
    availability_percent: 97.8,
    availability_period_end: at(0),
    availability_available_from: null,
  }),
  list_asset_history_events: (args) => {
    const query = args?.["query"] as { asset_id?: number; offset?: number } | undefined;
    if ((query?.offset ?? 0) > 0) return [];
    const assetId = Number(query?.asset_id ?? 1);
    return RECORDS.map((r) => historyEvent(r, assetId));
  },
  ai_list_history_to_structure: () => {
    const lines = [
      ...WORK_ORDERS.filter((w) => !codedWos.has(w.id)).map(woLine),
      ...RECORDS.filter((r) => !coded.has(r.id)).map(line),
    ].sort((a, b) => b.endedAt.localeCompare(a.endedAt));
    return { total: lines.length, lines };
  },
  ai_propose_history_coding: async (args) => {
    const request = args?.["request"] as { recordId: number; kind?: string };
    await new Promise((r) => setTimeout(r, 900));
    if (request.kind === "workOrder") {
      const w = WORK_ORDERS.find((x) => x.id === request.recordId);
      if (!w) return { status: "nothingFound", proposal: null };
      const [mode, cause, mechanism, detection, effect] = w.proposal;
      return {
        status: "proposed",
        proposal: {
          symptomId: null,
          failureModeId: mode,
          failureCauseId: cause,
          failureMechanismId: mechanism,
          detectionMethodId: detection,
          failureEffectId: effect,
          isFailure: null,
        },
      };
    }
    const r = RECORDS.find((x) => x.id === request.recordId);
    if (!r) return { status: "nothingFound", proposal: null };
    const [mode, detection, effect] = r.proposal;
    return {
      status: "proposed",
      proposal: {
        symptomId: null,
        failureModeId: mode,
        failureCauseId: null,
        failureMechanismId: null,
        detectionMethodId: detection,
        failureEffectId: effect,
        isFailure: null,
      },
    };
  },
  save_wo_history_coding: (args) => {
    const input = args?.["input"] as { record_id: number; expected_row_version: number };
    coded.add(input.record_id);
    return { record_id: input.record_id, row_version: input.expected_row_version + 1 };
  },
  complete_closed_wo_coding: (args) => {
    const input = args?.["input"] as { wo_id: number; expected_row_version: number };
    codedWos.add(input.wo_id);
    return { wo_id: input.wo_id, wo_row_version: input.expected_row_version + 1 };
  },
};
