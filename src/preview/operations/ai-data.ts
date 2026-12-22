// DESIGN PREVIEW ONLY: stand-in answers for the local AI assistants (ADR-006), so the rail item,
// Settings › Assistant IA and the assistant page render in a browser. The answer below is a fixed
// demonstration text, not the output of a model. Never imported by the app.
import type { Answers } from "@/mobile/preview/fake-engine";

type Emit = { onmessage: (message: unknown) => void };

const MODELS = [
  {
    id: "standard",
    label: "Maintafox IA Standard",
    sizeBytes: 3032091584,
    minTotalRamGb: 12,
    needFreeRamGb: 4.5,
    contextTokens: 8192,
    installed: true,
    partialBytes: 0,
  },
  {
    id: "light",
    label: "Maintafox IA Léger",
    sizeBytes: 1280835840,
    minTotalRamGb: 7.5,
    needFreeRamGb: 2.5,
    contextTokens: 6144,
    installed: false,
    partialBytes: 0,
  },
];

const STATUS = {
  supported: true,
  totalRamGb: 15.5,
  availableRamGb: 7.8,
  engineBundled: true,
  recommendedModelId: "standard",
  installedModelId: "standard",
  enabled: true,
  ready: true,
  engine: "ready",
  transferRunning: false,
  models: MODELS,
};

const CARDS = [
  {
    key: "S1",
    kind: "workOrder",
    id: 4,
    label: "OT-2026-0415 — Remplacer le joint de la vanne de purge chaudière",
    fields: [
      { key: "type", value: "corrective", label: "Corrective" },
      { key: "status", value: "in_progress" },
      { key: "urgency", value: "Haute" },
      { key: "equipment", value: "CHD-01 — Chaudière vapeur 1" },
      { key: "actualStart", value: "2026-12-08T07:30:00" },
      { key: "failureMode", value: "Fuite" },
    ],
    primary: true,
  },
  {
    key: "S2",
    kind: "equipment",
    id: 1,
    label: "CHD-01 — Chaudière vapeur 1",
    fields: [
      { key: "criticality", value: "A" },
      { key: "assetStatus", value: "ACTIVE_IN_SERVICE" },
      { key: "workOrders", value: "14" },
      { key: "preventive", value: "9" },
      { key: "failures", value: "3" },
      { key: "availabilityPercent", value: "97.5" },
      { key: "manufacturer", value: "Babcock" },
      { key: "site", value: "Atelier utilités" },
    ],
    primary: true,
  },
  {
    key: "S3",
    kind: "workOrder",
    id: 31,
    label: "OT-2026-0301 — Fuite sur vanne de purge",
    fields: [
      { key: "type", value: "corrective", label: "Corrective" },
      { key: "status", value: "closed" },
      { key: "date", value: "2026-09-14" },
      { key: "downtimeHours", value: "3.5" },
    ],
    primary: false,
  },
  {
    key: "S4",
    kind: "workOrder",
    id: 27,
    label: "OT-2026-0188 — Visite annuelle chaudière",
    fields: [
      { key: "type", value: "preventive", label: "Préventive systématique" },
      { key: "status", value: "closed" },
      { key: "date", value: "2026-06-02" },
    ],
    primary: false,
  },
];

/** Fixed demonstration lines (what the engine is made to write: one typed line each). */
const DEMO_LINES = [
  "RESUME: Joint de la vanne de purge usé : deuxième fuite en 3 mois [S1][S3].",
  "ETAPE: Consigner la chaudière CHD-01 et purger la ligne [S2].",
  "ETAPE: Vérifier l'absence de pression et de température sur la vanne.",
  "ETAPE: Déposer le chapeau, retirer l'ancien joint, nettoyer les portées.",
  "ETAPE: Poser un joint neuf de même référence, serrer en croix au couple prévu.",
  "ETAPE: Remettre en service progressivement.",
  "VERIFIER: Étanchéité à chaud après 30 minutes.",
  "SECURITE: Gants thermiques et lunettes ; consignation selon la procédure du site.",
];

const KIND: Record<string, string> = {
  RESUME: "summary",
  ETAPE: "step",
  VERIFIER: "check",
  SECURITE: "safety",
};

function toItem(line: string): { kind: string; text: string; sources: string[] } {
  const [prefix = "", ...rest] = line.split(": ");
  const body = rest.join(": ");
  const sources = [...body.matchAll(/\[(S\d+)\]/g)].map((m) => m[1] ?? "");
  return {
    kind: KIND[prefix] ?? "summary",
    text: body.replace(/\s*\[S\d+\]/g, ""),
    sources,
  };
}

export const AI_ANSWERS: Answers = {
  ai_status: () => STATUS,
  ai_warm_up: () => null,
  ai_cancel_chat: () => null,
  // "IA" in a text field: fixed demonstration transforms of the typed text, not a model.
  ai_assist: async (args) => {
    const request = args?.["request"] as { mode: string; text: string; language: string };
    await new Promise((r) => setTimeout(r, 600));
    const text = request.text.trim();
    if (request.mode === "complete") {
      const markers =
        request.language === "fr"
          ? ["[à préciser : cause]", "[à préciser : durée d'arrêt]"]
          : ["[to be specified: cause]", "[to be specified: downtime]"];
      return { status: "proposed", proposal: [text, ...markers].join("\n") };
    }
    const sentence = text.charAt(0).toUpperCase() + text.slice(1);
    return { status: "proposed", proposal: /[.!?]$/.test(sentence) ? sentence : `${sentence}.` };
  },
  // Demo only (synthetic): the structurer proposes the reference values of the preview's catalogue
  // (symptom "Fuite", mode "Fuite externe", and with a written cause: "Défaut de montage", "Usure");
  // the real one reads the plant's published values.
  ai_structure_wo: async () => {
    await new Promise((r) => setTimeout(r, 700));
    return {
      status: "proposed",
      proposal: {
        symptomId: 4101,
        failureModeId: 5206,
        failureCauseId: 14202,
        failureMechanismId: 15201,
        detectionMethodId: null,
        failureEffectId: null,
        isFailure: null,
      },
    };
  },
  ai_note_accepted_coding: async () => null,
  ai_chat: async (args) => {
    const channel = args?.["onEvent"] as Emit | undefined;
    channel?.onmessage({ kind: "cards", cards: CARDS });
    const items = [];
    for (const line of DEMO_LINES) {
      await new Promise((r) => setTimeout(r, 90));
      const item = toItem(line);
      items.push(item);
      channel?.onmessage({ kind: "item", item });
    }
    return {
      gate: "maintenance",
      answer: DEMO_LINES.join("\n"),
      items,
      cards: CARDS,
      cancelled: false,
    };
  },
};
