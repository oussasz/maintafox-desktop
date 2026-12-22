import { Loader2 } from "lucide-react";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { AiMark } from "@/components/ai/AiMark";
import { AiSuggestionChip } from "@/components/ai/AiSuggestionChip";
import { CodingNeedsStandard } from "@/components/ai/CodingNeedsStandard";
import {
  CONFIRM_FIELDS,
  type CodingValues,
  LOCKED_BY_CAUSE_ND,
  proposableFields,
  suggestionsFor,
} from "@/components/ai/coding-suggestions";
import { canProposeCoding, fieldAssistState } from "@/components/ai/field-assist";
import { ReferenceCombobox } from "@/components/reference/ReferenceCombobox";
import type { ReferenceTypeId } from "@/components/reference/reference-types";
import { Button } from "@/components/ui/button";
import { HelpHint } from "@/components/ui/help-hint";
import { Label } from "@/components/ui/label";
import { StatusChip } from "@/components/ui/status-chip";
import { PermissionContext } from "@/contexts/PermissionContext";
import { useFormatters } from "@/hooks/use-formatters";
import { appErrorReason, describeAppError } from "@/lib/app-error";
import {
  type HistoryLine,
  type HistoryQueue,
  listHistoryToStructure,
  proposeHistoryCoding,
} from "@/services/ai-history-service";
import { type AiStructureOutcome, type CodingField, cancelAnswer } from "@/services/ai-service";
import { saveWoHistoryCoding } from "@/services/asset-history-service";
import { completeClosedWoCoding } from "@/services/wo-closeout-service";
import { useAiStore } from "@/store/ai-store";
import { P } from "@shared/rbac/permissions.generated";

/** The coding fields of an imported record, their reference list and their label key. */
type Field = Extract<CodingField, "mode" | "cause" | "mechanism" | "detection" | "effect">;
const FIELDS: { field: Field; referenceType: ReferenceTypeId; labelKey: string }[] = [
  { field: "mode", referenceType: "work.failure_mode", labelKey: "failureMode" },
  { field: "cause", referenceType: "work.failure_cause", labelKey: "failureCause" },
  { field: "mechanism", referenceType: "work.failure_mechanism", labelKey: "mechanism" },
  { field: "detection", referenceType: "work.detection_method", labelKey: "detection" },
  { field: "effect", referenceType: "work.failure_effect", labelKey: "failureEffect" },
];
type Coding = Record<Field, number | null>;

/** A line's key: imported records and work orders have ids of their own, which may be equal. */
function keyOf(line: HistoryLine): string {
  return `${line.kind}:${line.recordId}`;
}

/** The fields the person may not fill on this line ("cause non déterminée" at the close). */
function lockedOn(line: HistoryLine, field: Field): boolean {
  return line.causeNotDetermined && LOCKED_BY_CAUSE_ND.includes(field);
}

function codingOf(line: HistoryLine): Coding {
  return {
    mode: null,
    cause: line.failureCauseId,
    mechanism: line.failureMechanismId,
    detection: line.detectionMethodId,
    effect: line.failureEffectId,
  };
}

/** The proposal of one line: being prepared, ready, stopped by the person, or failed. */
type Proposal =
  | { kind: "working"; requestId: string }
  | { kind: "done"; outcome: AiStructureOutcome }
  | { kind: "stopped" }
  | { kind: "failed"; reason: string };

/**
 * "À structurer" on the equipment's Historique tab (OT structurer, part 2): the failure lines that
 * have no failure mode, one at a time — imported from the former system, and closed work orders
 * that are a real failure. "Proposer" asks the AI for the failure mode, detection method and
 * effect (and, for a work order with a written root cause, the cause and mechanism, each to be
 * confirmed by a click); each value it fills is marked "Suggestion IA" until the person changes
 * it. Once asked, the next line's proposal is prepared while the person reviews the current one.
 * "Enregistrer" saves the line with the person's own right (`ot.edit` at the site): an imported
 * record through the history coding command, a closed work order through the post-close coding
 * command (the work order stays closed; audited).
 *
 * Shown only when the AI is ready, the person has `ia.use` and the work order edit right, and the
 * equipment has lines to structure. On the Léger model the queue stays, to code by hand, without
 * "Proposer".
 */
export function HistoryStructureQueue({
  assetId,
  refresh = 0,
  onSaved,
}: {
  assetId: number;
  /** Changes when a line may have been coded elsewhere (the record's own window). */
  refresh?: number;
  /** A line was saved: the timeline reloads. */
  onSaved: () => void;
}) {
  const { t } = useTranslation("equipment");
  const { formatDate, formatNumber } = useFormatters();
  const permissions = useContext(PermissionContext);
  const status = useAiStore((s) => s.status);
  const visible =
    fieldAssistState(status, permissions?.can(P.IA_USE) ?? false, false) === "ready" &&
    (permissions?.can(P.OT_EDIT) ?? false);
  const canPropose = canProposeCoding(status);

  const [queue, setQueue] = useState<HistoryQueue | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const [coding, setCoding] = useState<Coding>({
    mode: null,
    cause: null,
    mechanism: null,
    detection: null,
    effect: null,
  });
  const [aiFields, setAiFields] = useState<ReadonlySet<Field>>(new Set());
  /** AI values of the cause and mechanism not confirmed yet (a work order's written cause). */
  const [unconfirmed, setUnconfirmed] = useState<ReadonlySet<Field>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  /** The person asked for proposals: each line gets one, the next one prepared ahead. */
  const [auto, setAuto] = useState(false);
  const [proposals, setProposals] = useState<Record<string, Proposal>>({});

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    setLoadError(null);
    listHistoryToStructure(assetId)
      .then((q) => {
        if (!cancelled) setQueue(q);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(err);
      });
    return () => {
      cancelled = true;
    };
  }, [assetId, visible, reload, refresh]);

  const lines = useMemo(() => queue?.lines ?? [], [queue]);
  const at = Math.min(index, Math.max(lines.length - 1, 0));
  const current: HistoryLine | null = lines[at] ?? null;
  const next: HistoryLine | null =
    lines.length > 1 ? (lines[(at + 1) % lines.length] ?? null) : null;

  // A new line: its own coding, no AI mark, no notice. Reset while rendering, so no render (and no
  // answer arriving then) ever sees the new line with the previous line's values.
  const applied = useRef(new Set<string>());
  const currentKey = current ? keyOf(current) : null;
  const [codingLine, setCodingLine] = useState<string | null>(null);
  if (current && currentKey !== codingLine) {
    setCodingLine(currentKey);
    setCoding(codingOf(current));
    setAiFields(new Set());
    setUnconfirmed(new Set());
    setNotice(null);
    setSaveError(null);
    applied.current.delete(keyOf(current));
  }

  // Read when the answer comes (it may take a minute): the values on screen then, not at the click.
  const codingNow = useRef(coding);
  codingNow.current = coding;

  // Proposals still being prepared stop when the person leaves the page.
  const inFlight = useRef(new Set<string>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    const running = inFlight.current;
    return () => {
      mounted.current = false;
      for (const requestId of running) void cancelAnswer(requestId).catch(() => undefined);
      running.clear();
    };
  }, []);

  const start = useCallback((line: HistoryLine) => {
    const requestId = crypto.randomUUID();
    const key = keyOf(line);
    inFlight.current.add(requestId);
    setProposals((p) => ({ ...p, [key]: { kind: "working", requestId } }));
    proposeHistoryCoding({ requestId, kind: line.kind, recordId: line.recordId })
      .then((outcome) => {
        if (!mounted.current) return;
        setProposals((p) => ({
          ...p,
          [key]: outcome.status === "cancelled" ? { kind: "stopped" } : { kind: "done", outcome },
        }));
      })
      .catch((err: unknown) => {
        if (!mounted.current) return;
        setProposals((p) => ({
          ...p,
          [key]: { kind: "failed", reason: appErrorReason(err) },
        }));
      })
      .finally(() => inFlight.current.delete(requestId));
  }, []);

  // One question at a time: the current line first, then the next one ahead.
  useEffect(() => {
    if (!visible || !canPropose || !auto || !open || !current) return;
    if (Object.values(proposals).some((p) => p.kind === "working")) return;
    if (!proposals[keyOf(current)]) start(current);
    else if (next && !proposals[keyOf(next)]) start(next);
  }, [visible, canPropose, auto, open, current, next, proposals, start]);

  // The last loaded lines were all saved but more remain: read the next ones, once per save (an
  // answer that is empty again does not loop).
  const savedSinceLoad = useRef(false);
  useEffect(() => {
    if (!visible || !queue || queue.lines.length > 0 || queue.total === 0) return;
    if (!savedSinceLoad.current) return;
    savedSinceLoad.current = false;
    setReload((n) => n + 1);
  }, [visible, queue]);

  // The answer may come while the person is choosing values: it fills only what is still empty.
  const currentProposal = current ? proposals[keyOf(current)] : undefined;
  useEffect(() => {
    if (!current || !currentProposal || applied.current.has(keyOf(current))) return;
    if (currentProposal.kind === "failed") {
      setNotice(currentProposal.reason);
      applied.current.add(keyOf(current));
      return;
    }
    if (currentProposal.kind !== "done") return;
    applied.current.add(keyOf(current));
    const { outcome } = currentProposal;
    if (outcome.status !== "proposed" || !outcome.proposal) {
      setNotice(
        t(
          outcome.status === "noCatalogue"
            ? "history.structure.noCatalogue"
            : "history.structure.nothingFound",
        ),
      );
      return;
    }
    const values: CodingValues = { symptom: null, ...codingNow.current };
    const { values: filled, filled: fields } = suggestionsFor(values, outcome.proposal);
    // The cause and its mechanism only from a cause written on the work order (an imported record
    // has none), never after "cause non déterminée"; each one confirmed by a click.
    const kept = proposableFields(fields, {
      causeNotDetermined: current.causeNotDetermined,
      causeWritten: current.writtenCause != null,
    }).filter((f): f is Field => FIELDS.some((d) => d.field === f));
    setCoding((c) => {
      const out = { ...c };
      for (const f of kept) out[f] = c[f] ?? filled[f] ?? null;
      return out;
    });
    setAiFields(new Set(kept));
    setUnconfirmed(new Set(kept.filter((f) => CONFIRM_FIELDS.includes(f))));
    setNotice(
      kept.length > 0
        ? t("history.structure.filled", { count: kept.length })
        : t("history.structure.nothingEmpty"),
    );
  }, [current, currentProposal, t]);

  if (!visible) return null;
  if (loadError != null) {
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-f8 rounded-tile border border-tone-danger-border bg-tone-danger-bg px-f13 py-f8 text-sm text-tone-danger-fg"
      >
        <span>{t("history.structure.loadError")}</span>
        <Button variant="outline" size="compact" onClick={() => setReload((n) => n + 1)}>
          {t("history.structure.retry")}
        </Button>
      </div>
    );
  }
  if (!queue || queue.total === 0) return null;

  const propose = () => {
    if (!current) return;
    const key = keyOf(current);
    const p = proposals[key];
    if (p && (p.kind === "stopped" || p.kind === "failed")) {
      applied.current.delete(key);
      setProposals((all) => {
        const rest = { ...all };
        delete rest[key];
        return rest;
      });
    }
    setNotice(null);
    setAuto(true);
  };

  const stop = () => {
    // Stops the line being prepared; no new question until the person asks again.
    setAuto(false);
    for (const p of Object.values(proposals)) {
      if (p.kind === "working") void cancelAnswer(p.requestId).catch(() => undefined);
    }
  };

  const change = (field: Field, value: number | null) => {
    setCoding((c) => ({ ...c, [field]: value }));
    setAiFields((s) => {
      if (!s.has(field)) return s;
      const out = new Set(s);
      out.delete(field);
      return out;
    });
    setUnconfirmed((s) => {
      if (!s.has(field)) return s;
      const out = new Set(s);
      out.delete(field);
      return out;
    });
  };

  const confirm = (field: Field) =>
    setUnconfirmed((s) => {
      const out = new Set(s);
      out.delete(field);
      return out;
    });

  // AI values of the cause or mechanism still to confirm (an emptied field needs none).
  const toConfirm = [...unconfirmed].filter((f) => coding[f] != null);

  const skip = () => {
    if (lines.length > 1) setIndex((at + 1) % lines.length);
  };

  const save = async () => {
    if (!current || coding.mode == null || toConfirm.length > 0) return;
    const saved = keyOf(current);
    setSaving(true);
    setSaveError(null);
    try {
      if (current.kind === "workOrder") {
        await completeClosedWoCoding({
          wo_id: current.recordId,
          expected_row_version: current.rowVersion,
          failure_mode_id: coding.mode,
          failure_cause_id: coding.cause,
          failure_mechanism_id: coding.mechanism,
          detection_method_id: coding.detection,
          failure_effect_id: coding.effect,
        });
      } else {
        await saveWoHistoryCoding({
          record_id: current.recordId,
          expected_row_version: current.rowVersion,
          failure_mode_id: coding.mode,
          failure_cause_id: coding.cause,
          failure_mechanism_id: coding.mechanism,
          detection_method_id: coding.detection,
          failure_effect_id: coding.effect,
        });
      }
      // A proposal still being prepared for the saved line is no longer needed.
      const pending = proposals[saved];
      if (pending?.kind === "working") void cancelAnswer(pending.requestId).catch(() => undefined);
      setProposals((all) => {
        const rest = { ...all };
        delete rest[saved];
        return rest;
      });
      savedSinceLoad.current = true;
      setQueue((q) =>
        q ? { total: q.total - 1, lines: q.lines.filter((l) => keyOf(l) !== saved) } : q,
      );
      onSaved();
    } catch (err) {
      setSaveError(describeAppError(err).title);
      // Changed or coded elsewhere meanwhile: read the line again (its new version; a line coded
      // elsewhere leaves). The values on screen stay while it is the same line.
      setReload((n) => n + 1);
    } finally {
      setSaving(false);
    }
  };

  // The current line's question, or the next line's being prepared ahead: both can be stopped.
  const working = Object.values(proposals).some((p) => p.kind === "working");
  const workingHere = currentProposal?.kind === "working";
  const position = at + 1;

  return (
    <section
      aria-label={t("history.structure.title")}
      className="rounded-tile border border-border bg-surface-1"
      data-testid="history-structure-queue"
    >
      <div className="flex flex-wrap items-center gap-x-f8 gap-y-f5 px-f13 py-f8">
        <AiMark className="!h-f13 !w-f13" />
        <h3 className="whitespace-nowrap text-sm font-semibold">{t("history.structure.title")}</h3>
        <StatusChip
          tone="attention"
          label={t("history.structure.count", { count: queue.total })}
          className="whitespace-nowrap"
        />
        <HelpHint label={t("history.structure.title")}>{t("history.structure.help")}</HelpHint>
        <Button
          variant={open ? "ghost" : "outline"}
          size="compact"
          className="ml-auto"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
        >
          {open ? t("history.structure.hide") : t("history.structure.open")}
        </Button>
      </div>

      {open && current ? (
        <div className="space-y-f13 border-t border-border px-f13 py-f13">
          <div className="flex flex-wrap items-baseline gap-x-f8 gap-y-f3 text-sm">
            <StatusChip
              tone={current.kind === "workOrder" ? "info" : "neutral"}
              label={t(
                current.kind === "workOrder"
                  ? "history.structure.kindWorkOrder"
                  : "history.structure.kindRecord",
              )}
              className="whitespace-nowrap"
            />
            <span className="font-semibold">{current.reference}</span>
            <span className="text-muted-foreground">{formatDate(current.endedAt)}</span>
            {current.natureLabel ? <span>{current.natureLabel}</span> : null}
            {current.downtimeHours != null ? (
              <span className="text-muted-foreground">
                {t("history.structure.downtime", { hours: formatNumber(current.downtimeHours) })}
              </span>
            ) : null}
            <span className="ml-auto whitespace-nowrap text-xs text-muted-foreground">
              {t("history.structure.position", { index: position, total: queue.total })}
            </span>
          </div>

          <dl className="grid grid-cols-1 gap-x-f13 gap-y-f5 text-sm sm:grid-cols-[auto_1fr]">
            {(
              [
                [t("history.record.description"), current.description],
                [t("history.record.workDone"), current.workDone],
                [t("history.structure.writtenCause"), current.writtenCause],
              ] as const
            )
              .filter(([, value]) => value != null && value.trim() !== "")
              .map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="whitespace-nowrap text-muted-foreground">{label}</dt>
                  <dd className="whitespace-pre-wrap">{value}</dd>
                </div>
              ))}
          </dl>
          {current.kind === "workOrder" ? (
            <p className="text-xs text-muted-foreground">{t("history.structure.closedNote")}</p>
          ) : null}

          <div className="grid gap-f13 sm:grid-cols-2 xl:grid-cols-3">
            {FIELDS.map(({ field, referenceType, labelKey }) => {
              const label = t(`history.record.${labelKey}`);
              return (
                <div key={field} className="min-w-0 space-y-f3">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-f5 gap-y-f3">
                    <Label htmlFor={`structure-${field}`}>{label}</Label>
                    {aiFields.has(field) ? (
                      <AiSuggestionChip
                        field={label}
                        onConfirm={unconfirmed.has(field) ? () => confirm(field) : undefined}
                      />
                    ) : null}
                    {lockedOn(current, field) ? (
                      <span className="text-xs text-muted-foreground">
                        {t("history.structure.lockedByCauseNd")}
                      </span>
                    ) : null}
                  </div>
                  <ReferenceCombobox
                    id={`structure-${field}`}
                    referenceType={referenceType}
                    valueMode="id"
                    value={coding[field] != null ? String(coding[field]) : null}
                    onChange={(id) => change(field, id ? Number(id) : null)}
                    allowClear
                    allowCreate={false}
                    placeholder={t("history.record.choose")}
                    disabled={saving || lockedOn(current, field)}
                  />
                </div>
              );
            })}
          </div>

          {saveError ? (
            <p role="alert" className="text-sm text-tone-danger-fg">
              {saveError}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-f8">
            {working ? (
              <>
                <Loader2
                  className="h-f13 w-f13 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
                  aria-hidden
                />
                <span className="whitespace-nowrap text-xs text-muted-foreground">
                  {t(workingHere ? "history.structure.working" : "history.structure.preparingNext")}
                </span>
                <Button type="button" variant="ghost" size="compact" onClick={stop}>
                  {t("history.structure.stop")}
                </Button>
              </>
            ) : canPropose ? (
              <Button
                type="button"
                variant="outline"
                size="compact"
                className="shrink-0 gap-f5"
                disabled={saving || currentProposal?.kind === "done"}
                onClick={propose}
                data-testid="history-structure-propose"
              >
                <AiMark className="!h-f13 !w-f13" />
                {t("history.structure.propose")}
              </Button>
            ) : (
              <CodingNeedsStandard />
            )}
            {/* Always mounted, so a screen reader announces the notice when its text arrives. */}
            <span className="min-w-0 text-xs text-muted-foreground empty:hidden" role="status">
              {notice ?? ""}
            </span>
            <div className="ml-auto flex items-center gap-f8">
              {coding.mode == null ? (
                <span
                  id="history-structure-save-hint"
                  className="whitespace-nowrap text-xs text-muted-foreground"
                >
                  {t("history.structure.needMode")}
                </span>
              ) : toConfirm.length > 0 ? (
                <span id="history-structure-save-hint" className="text-xs text-muted-foreground">
                  {t("history.structure.confirmFirst")}
                </span>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="compact"
                disabled={saving || lines.length < 2}
                onClick={skip}
              >
                {t("history.structure.skip")}
              </Button>
              <Button
                type="button"
                size="compact"
                disabled={saving || coding.mode == null || toConfirm.length > 0}
                aria-describedby={
                  coding.mode == null || toConfirm.length > 0
                    ? "history-structure-save-hint"
                    : undefined
                }
                onClick={() => void save()}
                data-testid="history-structure-save"
              >
                {saving ? t("history.structure.saving") : t("history.structure.save")}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
