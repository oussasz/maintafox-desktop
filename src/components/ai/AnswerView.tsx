import { Eye, type LucideIcon, Search, ShieldAlert } from "lucide-react";
import type { ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import { AssetStatusBadge } from "@/components/assets/AssetStatusBadge";
import { CriticalityBadge } from "@/components/assets/CriticalityBadge";
import { useWoTypeLabels } from "@/components/wo/use-wo-type-labels";
import { mfTone } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { cn } from "@/lib/utils";
import type { AiField, AiItem, AiItemKind, AiSource } from "@/services/ai-service";
import { statusToI18nKey } from "@/utils/wo-status";

/** Fields shown as chips at the top of a card. */
const CHIP_KEYS = ["assetStatus", "status", "type", "urgency", "criticality"];
/** Equipment figures shown as tiles. */
const STAT_KEYS = ["workOrders", "preventive", "failures", "availabilityPercent"];
const DATE_KEYS = ["actualStart", "actualEnd", "closedAt", "date", "commissionedAt"];
const HOUR_KEYS = ["downtimeHours", "durationHours"];
/** Long texts the model reads but the card leaves to the record itself. */
const HIDDEN_KEYS = ["notes", "failureNotes"];

export function recordPath(source: Pick<AiSource, "kind" | "id">): string {
  return source.kind === "workOrder"
    ? `/work-orders?openWo=${source.id}`
    : `/equipment?assetId=${source.id}`;
}

/** The record's code, from its business label "CODE — title". */
export function recordCode(source: Pick<AiSource, "label">): string {
  return source.label.split(" — ")[0] ?? source.label;
}

function useFieldValue(): (field: AiField) => string {
  const { t } = useTranslation(["assistant", "ot"]);
  const { formatDate, formatNumber } = useFormatters();
  const { typeLabel } = useWoTypeLabels();
  return (field) => {
    // An order's status and type are codes, named as on the order screens.
    if (field.key === "status") return t(`ot:status.${statusToI18nKey(field.value)}`);
    if (field.key === "type") return typeLabel(field.value, field.label);
    if (DATE_KEYS.includes(field.key)) return formatDate(field.value);
    const n = Number(field.value);
    if (HOUR_KEYS.includes(field.key) && Number.isFinite(n)) {
      return t("card.hours", { value: formatNumber(n, { maximumFractionDigits: 1 }) });
    }
    if (field.key === "availabilityPercent" && Number.isFinite(n)) {
      return t("card.percent", { value: formatNumber(n, { maximumFractionDigits: 1 }) });
    }
    if (STAT_KEYS.includes(field.key) && Number.isFinite(n)) return formatNumber(n);
    return field.value;
  };
}

function RecordCard({ card }: { card: AiSource }): ReactElement {
  const { t } = useTranslation("assistant");
  const value = useFieldValue();
  const chips = card.fields.filter((f) => CHIP_KEYS.includes(f.key));
  const stats = card.fields.filter((f) => STAT_KEYS.includes(f.key));
  const rows = card.fields.filter(
    (f) => !CHIP_KEYS.includes(f.key) && !STAT_KEYS.includes(f.key) && !HIDDEN_KEYS.includes(f.key),
  );
  return (
    <article className="min-w-0 space-y-f8 rounded-card border border-surface-border bg-surface-1 p-f13">
      <header className="space-y-f3">
        <p className="text-xs font-semibold uppercase tracking-wide text-text-muted">
          {t(`card.kind.${card.kind}`)}
        </p>
        <Link
          to={recordPath(card)}
          className="line-clamp-2 break-words text-sm font-medium text-text-primary hover:underline"
        >
          {card.label}
        </Link>
      </header>
      {chips.length > 0 ? (
        <div className="flex flex-wrap gap-x-f13 gap-y-f3">
          {chips.map((f) =>
            f.key === "assetStatus" ? (
              <AssetStatusBadge key={f.key} code={f.value} title={t(`card.field.${f.key}`)} />
            ) : f.key === "criticality" ? (
              // A lone "A" says nothing: the shared badge shows the level, its name and bars.
              <CriticalityBadge key={f.key} criticality={f.value} />
            ) : (
              // Status and type are words: plain text, the field name in the tooltip.
              <span
                key={f.key}
                className="whitespace-nowrap text-xs text-text-primary"
                title={t(`card.field.${f.key}`)}
              >
                {value(f)}
              </span>
            ),
          )}
        </div>
      ) : null}
      {stats.length > 0 ? (
        <dl className="grid grid-cols-2 gap-f5">
          {stats.map((f) => (
            <div key={f.key} className="min-w-0 rounded-tile bg-surface-2 px-f8 py-f5">
              <dd className="whitespace-nowrap font-mono text-sm text-text-primary">{value(f)}</dd>
              <dt className="whitespace-nowrap text-xs text-text-muted">
                {t(`card.field.${f.key}`)}
              </dt>
            </div>
          ))}
        </dl>
      ) : null}
      {rows.length > 0 ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-f13 gap-y-f3 text-xs">
          {rows.map((f) => (
            <div key={f.key} className="contents">
              <dt className="whitespace-nowrap text-text-muted">{t(`card.field.${f.key}`)}</dt>
              <dd className="line-clamp-2 break-words text-text-primary">{value(f)}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </article>
  );
}

function HistoryList({ cards }: { cards: AiSource[] }): ReactElement {
  const { t } = useTranslation("assistant");
  const value = useFieldValue();
  const field = (card: AiSource, key: string) => card.fields.find((f) => f.key === key);
  return (
    <section className="min-w-0 rounded-card border border-surface-border bg-surface-1">
      <h4 className="px-f13 pt-f8 text-xs font-semibold uppercase tracking-wide text-text-muted">
        {t("card.history")}
      </h4>
      <ul className="divide-y divide-surface-border">
        {cards.map((card) => {
          const date = field(card, "date");
          const type = field(card, "type");
          const status = field(card, "status");
          return (
            <li
              key={card.key}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-f13 px-f13 py-f5"
            >
              <Link
                to={recordPath(card)}
                title={card.label}
                className="truncate text-sm text-text-primary hover:underline"
              >
                {card.label}
              </Link>
              <span className="whitespace-nowrap text-xs text-text-muted">
                {[type, status, date]
                  .map((f) => (f ? value(f) : undefined))
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The plant's own records for the question, read with the person's rights. */
export function PlantCards({ cards }: { cards: AiSource[] }): ReactElement | null {
  const primary = cards.filter((c) => c.primary);
  const recent = cards.filter((c) => !c.primary);
  if (cards.length === 0) return null;
  return (
    <div className="space-y-f8">
      {primary.length > 0 ? (
        <div className={cn("grid gap-f8", primary.length > 1 && "xl:grid-cols-2")}>
          {primary.map((c) => (
            <RecordCard key={c.key} card={c} />
          ))}
        </div>
      ) : null}
      {recent.length > 0 ? <HistoryList cards={recent} /> : null}
    </div>
  );
}

function SourceLinks({ keys, cards }: { keys: string[]; cards: AiSource[] }): ReactElement | null {
  const used = keys
    .map((k) => cards.find((c) => c.key === k))
    .filter((c): c is AiSource => c !== undefined);
  if (used.length === 0) return null;
  return (
    <span className="ml-f5 inline-flex flex-wrap gap-f3 align-baseline">
      {used.map((c) => (
        <Link
          key={c.key}
          to={recordPath(c)}
          title={c.label}
          className="whitespace-nowrap rounded-chip border border-surface-border px-f3 font-mono text-xs text-text-muted hover:text-text-primary"
        >
          {recordCode(c)}
        </Link>
      ))}
    </span>
  );
}

/** Findings and checks are marked by an icon in the tone colour (the voyant is for equipment only). */
const SECTIONS: {
  kind: AiItemKind;
  mark: { icon: LucideIcon; tone: "info" | "attention" } | null;
}[] = [
  { kind: "finding", mark: { icon: Search, tone: "info" } },
  { kind: "step", mark: null },
  { kind: "check", mark: { icon: Eye, tone: "attention" } },
];

/** The typed lines of an answer: summary, findings, steps, checks, safety. */
export function AnswerItems({
  items,
  cards,
  partial,
}: {
  items: AiItem[];
  cards: AiSource[];
  partial?: string | undefined;
}): ReactElement {
  const { t } = useTranslation("assistant");
  const summary = items.filter((i) => i.kind === "summary");
  const safety = items.filter((i) => i.kind === "safety");
  return (
    <div className="space-y-f13">
      {summary.map((i, n) => (
        <p key={n} className="text-sm font-medium text-text-primary">
          {i.text}
          <SourceLinks keys={i.sources} cards={cards} />
        </p>
      ))}
      {SECTIONS.map(({ kind, mark }) => {
        const list = items.filter((i) => i.kind === kind);
        if (list.length === 0) return null;
        return (
          <section key={kind} className="space-y-f5">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-text-muted">
              {t(`answer.section.${kind}`)}
            </h4>
            <ol className="space-y-f5">
              {list.map((i, n) => (
                <li key={n} className="flex items-start gap-f8 text-sm text-text-primary">
                  {mark ? (
                    <mark.icon
                      className={cn("mt-f3 h-f13 w-f13 shrink-0", mfTone[mark.tone].text)}
                      aria-hidden
                    />
                  ) : (
                    <span className="flex h-f21 w-f21 shrink-0 items-center justify-center rounded-full bg-surface-3 font-mono text-xs text-text-primary">
                      {n + 1}
                    </span>
                  )}
                  <span className="min-w-0 break-words">
                    {i.text}
                    <SourceLinks keys={i.sources} cards={cards} />
                  </span>
                </li>
              ))}
            </ol>
          </section>
        );
      })}
      {safety.length > 0 ? (
        <section className={cn("space-y-f3 rounded-tile border px-f13 py-f8", mfTone.warning.chip)}>
          <h4 className="flex items-center gap-f5 text-xs font-semibold uppercase tracking-wide">
            <ShieldAlert className="h-f13 w-f13" aria-hidden />
            {t("answer.section.safety")}
          </h4>
          <ul className="space-y-f3 text-sm">
            {safety.map((i, n) => (
              <li key={n} className="break-words">
                {i.text}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {partial ? (
        <p className="text-sm text-text-muted">
          {partial}
          <span className="ml-f3 inline-block h-f13 w-px animate-pulse bg-text-muted align-middle" />
        </p>
      ) : null}
    </div>
  );
}
