// DESIGN PREVIEW ONLY (never built into the app): stand-in answers for every `msg_*` command of the
// internal messaging (drawer, groups, retention). Realistic maintenance conversations; the state
// lives in this module so that marking read, starring, sending and saving a group visibly work.
import type { Answers } from "@/mobile/preview/fake-engine";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const at = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

function arg<T>(args: Record<string, unknown> | undefined, key: string): T | undefined {
  return args?.[key] as T | undefined;
}

// ── Categories (MSG.CATEGORY, with English labels) ───────────────────────────
const CATEGORIES = [
  { code: "INFO", label: "Information", label_en: "Information" },
  { code: "ACTION", label: "Demande d'action", label_en: "Action request" },
  { code: "HANDOVER", label: "Passation de poste", label_en: "Shift handover" },
  { code: "SAFETY", label: "Sécurité", label_en: "Safety" },
];
const cat = (code: string | null) => CATEGORIES.find((c) => c.code === code) ?? null;

// ── Records linked from messages ─────────────────────────────────────────────
interface Card {
  record_kind: string;
  record_id: number | null;
  available: boolean;
  code: string | null;
  title: string | null;
  status_code: string | null;
  status_label: string | null;
}
const card = (
  record_kind: string,
  record_id: number,
  code: string,
  title: string,
  status_code: string,
  status_label: string,
): Card => ({ record_kind, record_id, available: true, code, title, status_code, status_label });

const WO_FILTER = card(
  "work_orders",
  41,
  "OT-2026-0398",
  "Remplacement filtre d'aspiration",
  "in_progress",
  "En exécution",
);
const WO_PUMP = card(
  "work_orders",
  44,
  "OT-2026-0412",
  "Fuite au presse-étoupe pompe de reprise",
  "planning",
  "Planification",
);
const EQ_COMP = card(
  "equipment",
  12,
  "CMP-02",
  "Compresseur d'air 2",
  "maintenance",
  "En maintenance",
);
const EQ_PUMP = card("equipment", 31, "P-12", "Pompe de reprise P-12", "service", "En service");
const PERMIT = card(
  "work_permits",
  8,
  "PTW-2026-0231",
  "Consignation TGBT — arrêt four",
  "active",
  "Actif",
);
const DI_VIB = card(
  "intervention_requests",
  77,
  "DI-2026-0189",
  "Vibrations anormales roulement P-12",
  "submitted",
  "Soumise",
);
const PROTECTED: Card = {
  record_kind: "work_orders",
  record_id: null,
  available: false,
  code: null,
  title: null,
  status_code: null,
  status_label: null,
};

// ── People, teams, groups ────────────────────────────────────────────────────
const RECIPIENTS = [
  {
    kind: "user",
    id: 3,
    label: "Samir Ouali",
    detail: "Technicien mécanicien",
    member_count: null,
  },
  { kind: "user", id: 4, label: "Meriem Saidi", detail: "Magasinière", member_count: null },
  {
    kind: "user",
    id: 5,
    label: "Lilia Mansouri",
    detail: "Ingénieure fiabilité",
    member_count: null,
  },
  {
    kind: "user",
    id: 6,
    label: "Yacine Belkacem",
    detail: "Technicien électricien",
    member_count: null,
  },
  {
    kind: "user",
    id: 8,
    label: "Rachid Meziane",
    detail: "Responsable maintenance",
    member_count: null,
  },
  { kind: "user", id: 9, label: "Nadia Benali", detail: "HSE", member_count: null },
  {
    kind: "team",
    id: 2,
    label: "Équipe mécanique A",
    detail: "Atelier mécanique",
    member_count: 6,
  },
  { kind: "team", id: 3, label: "Équipe de nuit", detail: "Production", member_count: 8 },
  { kind: "msg_group", id: 1, label: "Responsables maintenance", detail: null, member_count: 5 },
  { kind: "msg_group", id: 2, label: "Arrêt four 2026", detail: null, member_count: 12 },
];
const ME = { kind: "user", ref_id: 7, label: "Brahimi O.", code: null };
const part = (kind: string, id: number) => {
  const r = RECIPIENTS.find((x) => x.kind === kind && x.id === id) as (typeof RECIPIENTS)[number];
  return { kind, ref_id: id, label: r.label, code: r.detail };
};

// ── Conversations ────────────────────────────────────────────────────────────
interface Msg {
  message_id: number;
  author_name: string;
  is_mine: boolean;
  body: string;
  sent_at: string;
  reply_to: { message_id: number; author_name: string; excerpt: string } | null;
  links: Card[];
  attachments: {
    attachment_id: number;
    file_name: string;
    mime_type: string;
    byte_size: number;
    relative_path: string | null;
  }[];
}
interface Thread {
  id: number;
  subject: string;
  category: string | null;
  important: boolean;
  createdBy: string;
  createdByMe: boolean;
  participants: ReturnType<typeof part>[];
  messages: Msg[];
  /** Messages after this id are unread. */
  readUpTo: number;
  starred: boolean;
  archived: boolean;
  muted: boolean;
}
const msg = (
  id: number,
  author: string,
  body: string,
  ago: number,
  extra: Partial<Msg> = {},
): Msg => ({
  message_id: id,
  author_name: author,
  is_mine: author === ME.label,
  body,
  sent_at: at(-ago),
  reply_to: null,
  links: [],
  attachments: [],
  ...extra,
});

const THREADS: Thread[] = [
  {
    id: 1,
    subject: "Filtre compresseur 2",
    category: "ACTION",
    important: true,
    createdBy: "Meriem Saidi",
    createdByMe: false,
    participants: [part("team", 2), part("user", 4), ME],
    readUpTo: 102,
    starred: false,
    archived: false,
    muted: false,
    messages: [
      msg(
        101,
        "Meriem Saidi",
        "Le filtre pour le compresseur d'air 2 est arrivé au magasin.",
        6 * HOUR,
      ),
      msg(
        102,
        "Meriem Saidi",
        "Livré à 15 h, réservé sur l'OT.\nBon de livraison joint.",
        5 * HOUR,
        {
          links: [WO_FILTER],
          attachments: [
            {
              attachment_id: 1,
              file_name: "BL-88412.pdf",
              mime_type: "application/pdf",
              byte_size: 214_000,
              relative_path: null,
            },
          ],
        },
      ),
      msg(
        103,
        "Samir Ouali",
        "Filtre arrivé, je le monte demain à 7 h.\nIl faudra isoler le compresseur avant.",
        2 * HOUR,
        {
          reply_to: {
            message_id: 102,
            author_name: "Meriem Saidi",
            excerpt: "Livré à 15 h, réservé sur l'OT.",
          },
          links: [EQ_COMP, PROTECTED],
        },
      ),
    ],
  },
  {
    id: 2,
    subject: "Roulement pompe P-12 : vibrations",
    category: "ACTION",
    important: false,
    createdBy: "Lilia Mansouri",
    createdByMe: false,
    participants: [part("user", 5), part("user", 3), ME],
    readUpTo: 200,
    starred: false,
    archived: false,
    muted: false,
    messages: [
      msg(
        201,
        "Lilia Mansouri",
        "Analyse vibratoire de ce matin : le niveau du roulement côté accouplement dépasse le seuil d'alerte.",
        30 * HOUR,
        {
          links: [EQ_PUMP, DI_VIB],
        },
      ),
      msg(
        202,
        "Lilia Mansouri",
        "J'ai ouvert l'OT pour le remplacement, à planifier avant l'arrêt.",
        26 * HOUR,
        { links: [WO_PUMP] },
      ),
      msg(203, "Brahimi O.", "Bien reçu, je le mets en planification cette semaine.", 24 * HOUR),
    ],
  },
  {
    id: 3,
    subject: "Passation 06:00 — 3 points",
    category: "HANDOVER",
    important: false,
    createdBy: "Amine Cherif",
    createdByMe: false,
    participants: [part("team", 3), ME],
    readUpTo: 0,
    starred: false,
    archived: false,
    muted: false,
    messages: [
      msg(
        301,
        "Amine Cherif",
        "1. Pompe P-12 : fuite légère au presse-étoupe, à surveiller.\n2. Convoyeur ligne 3 graissé.\n3. Alarme niveau bas cuve B2 acquittée, sonde à contrôler.",
        3 * HOUR,
        { links: [EQ_PUMP] },
      ),
    ],
  },
  {
    id: 4,
    subject: "Consignation TGBT — permis validé",
    category: "SAFETY",
    important: true,
    createdBy: "Nadia Benali",
    createdByMe: false,
    participants: [part("msg_group", 1), part("user", 9), ME],
    readUpTo: 400,
    starred: true,
    archived: false,
    muted: false,
    messages: [
      msg(
        401,
        "Nadia Benali",
        "Permis validé. Consignation à 8 h : personne n'intervient sur le TGBT avant la levée.",
        20 * HOUR,
        { links: [PERMIT] },
      ),
      msg(
        402,
        "Nadia Benali",
        "Rappel : cadenas personnels obligatoires, un par intervenant.",
        4 * HOUR,
      ),
    ],
  },
  {
    id: 5,
    subject: "Arrêt four — semaine 51",
    category: "INFO",
    important: false,
    createdBy: "Brahimi O.",
    createdByMe: true,
    participants: [part("msg_group", 2), part("user", 8), ME],
    readUpTo: 500,
    starred: false,
    archived: false,
    muted: false,
    messages: [
      msg(
        501,
        "Brahimi O.",
        "Planning v2 en pièce jointe, merci de confirmer vos disponibilités avant jeudi.",
        2 * DAY,
        {
          attachments: [
            {
              attachment_id: 2,
              file_name: "arret-four-s51-v2.xlsx",
              mime_type: "application/vnd.ms-excel",
              byte_size: 86_500,
              relative_path: null,
            },
          ],
        },
      ),
    ],
  },
  {
    id: 6,
    subject: "Étalonnage débitmètre",
    category: "INFO",
    important: false,
    createdBy: "Lilia Mansouri",
    createdByMe: false,
    participants: [part("user", 5), ME],
    readUpTo: 600,
    starred: true,
    archived: false,
    muted: false,
    messages: [
      msg(601, "Lilia Mansouri", "Certificat joint, valable jusqu'en 12/2027.", 3 * DAY, {
        attachments: [
          {
            attachment_id: 3,
            file_name: "certificat-etalonnage-FT-204.pdf",
            mime_type: "application/pdf",
            byte_size: 322_000,
            relative_path: null,
          },
        ],
      }),
    ],
  },
  {
    id: 7,
    subject: "Pièces stratégiques 2027",
    category: null,
    important: false,
    createdBy: "Rachid Meziane",
    createdByMe: false,
    participants: [part("user", 8), ME],
    readUpTo: 700,
    starred: false,
    archived: true,
    muted: false,
    messages: [msg(701, "Rachid Meziane", "Liste à compléter avant vendredi.", 9 * DAY)],
  },
];
let nextThread = 100;
let nextMessage = 1000;

const lastOf = (t: Thread) => t.messages[t.messages.length - 1] as Msg;
const unreadOf = (t: Thread) =>
  t.messages.filter((m) => m.message_id > t.readUpTo && !m.is_mine).length;
const firstUnread = (t: Thread) =>
  t.messages.find((m) => m.message_id > t.readUpTo && !m.is_mine)?.message_id ?? null;

function summary(t: Thread) {
  const last = lastOf(t);
  const c = cat(t.category);
  return {
    thread_id: t.id,
    subject: t.subject,
    category_code: t.category,
    category_label: c?.label ?? null,
    category_label_en: c?.label_en ?? null,
    is_important: t.important,
    created_by_name: t.createdBy,
    last_message_at: last.sent_at,
    last_author_name: last.author_name,
    last_author_is_me: last.is_mine,
    snippet: last.body.split("\n")[0]?.slice(0, 120) ?? null,
    unread_count: t.muted ? 0 : unreadOf(t),
    is_starred: t.starred,
    is_archived: t.archived,
    is_muted: t.muted,
    has_links: t.messages.some((m) => m.links.length > 0),
    has_attachments: t.messages.some((m) => m.attachments.length > 0),
    participants: t.participants,
  };
}

function detail(t: Thread) {
  const c = cat(t.category);
  return {
    thread_id: t.id,
    subject: t.subject,
    category_code: t.category,
    category_label: c?.label ?? null,
    category_label_en: c?.label_en ?? null,
    is_important: t.important,
    created_by_name: t.createdBy,
    created_at: t.messages[0]?.sent_at ?? at(0),
    participants: t.participants,
    messages: t.messages,
    first_unread_message_id: firstUnread(t),
    is_starred: t.starred,
    is_archived: t.archived,
    is_muted: t.muted,
  };
}

const threadOf = (id: number | undefined) => THREADS.find((t) => t.id === id);

// ── Groups and retention ─────────────────────────────────────────────────────
interface Group {
  id: number;
  name: string;
  description: string;
  is_active: boolean;
  members: { kind: string; ref_id: number; label: string; code: string | null }[];
  row_version: number;
}
const GROUPS: Group[] = [
  {
    id: 1,
    name: "Responsables maintenance",
    description: "Chefs d'atelier, planification et fiabilité.",
    is_active: true,
    members: [
      { kind: "user", ref_id: 8, label: "Rachid Meziane", code: "Responsable maintenance" },
      { kind: "user", ref_id: 5, label: "Lilia Mansouri", code: "Ingénieure fiabilité" },
      { kind: "team", ref_id: 2, label: "Équipe mécanique A", code: "Atelier mécanique" },
    ],
    row_version: 3,
  },
  {
    id: 2,
    name: "Arrêt four 2026",
    description: "Tous les intervenants de l'arrêt annuel du four.",
    is_active: true,
    members: [
      { kind: "org_node", ref_id: 1, label: "Atelier four", code: null },
      { kind: "team", ref_id: 3, label: "Équipe de nuit", code: "Production" },
    ],
    row_version: 1,
  },
  {
    id: 3,
    name: "Astreinte électricité",
    description: "Ancienne rotation, remplacée.",
    is_active: false,
    members: [
      { kind: "user", ref_id: 6, label: "Yacine Belkacem", code: "Technicien électricien" },
    ],
    row_version: 2,
  },
];
const groupView = (g: Group) => ({
  ...g,
  people_count: g.members.reduce(
    (n, m) => n + (m.kind === "team" ? 6 : m.kind === "org_node" ? 9 : 1),
    0,
  ),
});
let retentionYears = 3;
const RETENTION_RANGE = { min_years: 1, max_years: 10, default_years: 3 };

export const MESSAGING_ANSWERS: Answers = {
  msg_unread_count: () =>
    THREADS.filter((t) => !t.archived && !t.muted).reduce((n, t) => n + unreadOf(t), 0),
  msg_list_threads: (a) => {
    const folder = arg<string>(a, "folder") ?? "inbox";
    const q = (arg<string>(a, "search") ?? "").trim().toLowerCase();
    return THREADS.filter((t) => {
      if (folder === "archived") return t.archived;
      if (t.archived) return false;
      if (folder === "starred") return t.starred;
      if (folder === "sent") return t.createdByMe;
      return !t.createdByMe || t.messages.some((m) => !m.is_mine);
    })
      .filter(
        (t) =>
          !q || `${t.subject} ${t.messages.map((m) => m.body).join(" ")}`.toLowerCase().includes(q),
      )
      .sort((x, y) => lastOf(y).sent_at.localeCompare(lastOf(x).sent_at))
      .map(summary);
  },
  msg_get_thread: (a) => {
    const t = threadOf(arg<number>(a, "threadId"));
    if (!t) throw new Error("MSG_THREAD_NOT_FOUND: conversation not found");
    return detail(t);
  },
  msg_mark_thread: (a) => {
    const t = threadOf(arg<number>(a, "threadId"));
    if (!t) throw new Error("MSG_THREAD_NOT_FOUND: conversation not found");
    switch (arg<string>(a, "mark")) {
      case "read":
        t.readUpTo = lastOf(t).message_id;
        break;
      case "star":
        t.starred = true;
        break;
      case "unstar":
        t.starred = false;
        break;
      case "archive":
        t.archived = true;
        break;
      case "unarchive":
        t.archived = false;
        break;
      case "mute":
        t.muted = true;
        break;
      case "unmute":
        t.muted = false;
        break;
      default:
        throw new Error("MSG_MARK_UNKNOWN: unknown mark");
    }
    return null;
  },
  msg_create_thread: (a) => {
    const input = arg<{
      subject: string;
      category_code: string | null;
      is_important: boolean;
      recipients: { kind: string; id: number }[];
      body: string;
    }>(a, "input");
    if (!input) throw new Error("MSG_NO_RECIPIENT: no recipient");
    const id = nextThread++;
    const mid = nextMessage++;
    THREADS.push({
      id,
      subject: input.subject,
      category: input.category_code,
      important: input.is_important,
      createdBy: ME.label,
      createdByMe: true,
      participants: [...input.recipients.map((r) => part(r.kind, r.id)), ME],
      readUpTo: mid,
      starred: false,
      archived: false,
      muted: false,
      messages: [msg(mid, ME.label, input.body, 0)],
    });
    return { thread_id: id, message_id: mid };
  },
  msg_send_message: (a) => {
    const input = arg<{ thread_id: number; body: string; reply_to_message_id: number | null }>(
      a,
      "input",
    );
    const t = threadOf(input?.thread_id);
    if (!t || !input) throw new Error("MSG_THREAD_NOT_FOUND: conversation not found");
    const mid = nextMessage++;
    const replied = t.messages.find((m) => m.message_id === input.reply_to_message_id);
    t.messages.push(
      msg(mid, ME.label, input.body, 0, {
        reply_to: replied
          ? {
              message_id: replied.message_id,
              author_name: replied.author_name,
              excerpt: replied.body.slice(0, 80),
            }
          : null,
      }),
    );
    t.readUpTo = mid;
    return { thread_id: t.id, message_id: mid };
  },
  msg_add_participants: (a) => {
    const t = threadOf(arg<number>(a, "threadId"));
    const rs = arg<{ kind: string; id: number }[]>(a, "recipients") ?? [];
    for (const r of rs) t?.participants.push(part(r.kind, r.id));
    return rs.length;
  },
  msg_search_recipients: (a) => {
    const q = (arg<string>(a, "query") ?? "").trim().toLowerCase();
    return RECIPIENTS.filter((r) => !q || `${r.label} ${r.detail ?? ""}`.toLowerCase().includes(q));
  },
  msg_search_link_targets: (a) => {
    const q = (arg<string>(a, "query") ?? "").trim().toLowerCase();
    return [WO_FILTER, WO_PUMP, DI_VIB, EQ_COMP, EQ_PUMP, PERMIT].filter(
      (c) => !q || `${c.code} ${c.title}`.toLowerCase().includes(q),
    );
  },
  msg_list_categories: () => CATEGORIES,
  msg_add_attachment: (a) => ({
    attachment_id: nextMessage++,
    file_name: String(arg<string>(a, "fileName") ?? "fichier"),
    mime_type: String(arg<string>(a, "mimeType") ?? "application/octet-stream"),
    byte_size: (arg<number[]>(a, "fileBytes") ?? []).length,
    relative_path: null,
  }),
  msg_read_attachment: () => ({
    file_name: "exemple.txt",
    mime_type: "text/plain",
    bytes: [80, 114, 101, 118, 105, 101, 119],
  }),
  msg_list_groups: () => GROUPS.map(groupView),
  msg_save_group: (a) => {
    const input = arg<{
      id: number | null;
      expected_row_version: number | null;
      name: string;
      description: string;
      members: { kind: string; id: number }[];
    }>(a, "input");
    if (!input || input.name.trim() === "")
      throw new Error("MSG_GROUP_NAME_REQUIRED: name required");
    if (
      GROUPS.some(
        (g) => g.id !== input.id && g.name.toLowerCase() === input.name.trim().toLowerCase(),
      )
    ) {
      throw new Error("MSG_GROUP_NAME_TAKEN: name taken");
    }
    const labelOf = (k: string, id: number) =>
      k === "org_node"
        ? `Entité ${id}`
        : (RECIPIENTS.find((r) => r.kind === k && r.id === id)?.label ?? "Membre");
    const members = input.members.map((m) => ({
      kind: m.kind,
      ref_id: m.id,
      label: labelOf(m.kind, m.id),
      code: null,
    }));
    const existing = GROUPS.find((g) => g.id === input.id);
    if (existing) {
      if (existing.row_version !== input.expected_row_version)
        throw new Error("MSG_GROUP_STALE: changed meanwhile");
      Object.assign(existing, {
        name: input.name.trim(),
        description: input.description,
        members,
        row_version: existing.row_version + 1,
      });
      return existing.id;
    }
    const id = GROUPS.length + 1;
    GROUPS.push({
      id,
      name: input.name.trim(),
      description: input.description,
      is_active: true,
      members,
      row_version: 1,
    });
    return id;
  },
  msg_set_group_active: (a) => {
    const g = GROUPS.find((x) => x.id === arg<number>(a, "groupId"));
    if (!g) throw new Error("MSG_GROUP_NOT_FOUND: group not found");
    if (g.row_version !== arg<number>(a, "expectedRowVersion"))
      throw new Error("MSG_GROUP_STALE: changed meanwhile");
    g.is_active = Boolean(arg<boolean>(a, "active"));
    g.row_version += 1;
    return null;
  },
  msg_get_retention: () => ({ retention_years: retentionYears, ...RETENTION_RANGE }),
  msg_preview_retention: (a) => {
    const years = arg<number>(a, "years") ?? retentionYears;
    const cutoff = new Date();
    cutoff.setFullYear(cutoff.getFullYear() - years);
    // Shorter periods remove more of the sample history.
    const conversations = Math.max(0, (3 - years) * 14 + (years < 3 ? 6 : 0));
    return {
      retention_years: years,
      conversations_removed: conversations,
      messages_removed: conversations * 5,
      cutoff: cutoff.toISOString(),
    };
  },
  msg_set_retention: (a) => {
    retentionYears = arg<number>(a, "years") ?? retentionYears;
    return { retention_years: retentionYears, ...RETENTION_RANGE };
  },
};
