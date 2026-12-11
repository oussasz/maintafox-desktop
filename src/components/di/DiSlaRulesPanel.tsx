/**
 * DiSlaRulesPanel.tsx
 *
 * Admin panel for viewing and editing SLA rules.
 * Gated behind `di.admin` permission.
 *
 * Phase 2 – Sub-phase 04 – Sprint S4.
 */

import type { ColumnDef } from "@tanstack/react-table";
import { Save } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { UrgencyBadge } from "@/components/common/urgency/UrgencyBadge";
import { DataTable } from "@/components/data/DataTable";
import { useDiReferenceLabels } from "@/components/di/di-reference-labels";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/data-state";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { HelpHint } from "@/components/ui/help-hint";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { describeAppError } from "@/lib/app-error";
import { listSlaRules, updateSlaRule } from "@/services/di-conversion-service";
import type { DiSlaRule, SlaRuleUpdateInput } from "@shared/ipc-types";

// ── Props ───────────────────────────────────────────────────────────────────

interface DiSlaRulesPanelProps {
  open: boolean;
  onClose: () => void;
}

// ── Local draft type (tracks unsaved edits per rule) ────────────────────────

/** Hours stay as typed text so a field can be cleared while editing; checked on save. */
interface RuleDraft {
  target_response_hours: string;
  target_resolution_hours: string;
  escalation_threshold_hours: string;
  is_active: boolean;
  dirty: boolean;
}

/** One rule as a table line, with its unsaved edits. */
interface RuleLine {
  rule: DiSlaRule;
  draft: RuleDraft;
}

type HoursField =
  | "target_response_hours"
  | "target_resolution_hours"
  | "escalation_threshold_hours";

/** One editable hours column; the handler is read from `live` so the field keeps its focus. */
function hoursColumn(
  live: {
    current: { updateDraft: (id: number, patch: Partial<Omit<RuleDraft, "dirty">>) => void };
  },
  id: string,
  header: string,
  field: HoursField,
): ColumnDef<RuleLine> {
  return {
    id,
    header,
    enableSorting: false,
    cell: ({ row: { original: l } }) => (
      <Input
        type="number"
        min={0}
        step={1}
        aria-label={header}
        className="w-24 text-end"
        value={l.draft[field]}
        onChange={(e) => live.current.updateDraft(l.rule.id, { [field]: e.target.value })}
      />
    ),
  };
}

// ── Component ───────────────────────────────────────────────────────────────

export function DiSlaRulesPanel({ open, onClose }: DiSlaRulesPanelProps) {
  const { t } = useTranslation("di");
  const { originLabel } = useDiReferenceLabels();
  // L1-28: a rule is named by what it covers, in the user's language (the stored name is the
  // seed's English label, e.g. "Critical - All Origins").
  const ruleScope = useCallback(
    (rule: DiSlaRule): string => {
      const parts = [rule.origin_type ? originLabel(rule.origin_type) : t("sla.scopeAllOrigins")];
      if (rule.asset_criticality_class) {
        parts.push(t("sla.scopeCriticality", { code: rule.asset_criticality_class }));
      }
      return parts.join(" · ");
    },
    [originLabel, t],
  );

  const [rules, setRules] = useState<DiSlaRule[]>([]);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<number, RuleDraft>>({});
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [savingId, setSavingId] = useState<number | null>(null);

  // ── Load rules ──────────────────────────────────────────────────────────

  const loadRules = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await listSlaRules();
      setRules(data);
      const newDrafts: Record<number, RuleDraft> = {};
      for (const r of data) {
        newDrafts[r.id] = {
          target_response_hours: String(r.target_response_hours),
          target_resolution_hours: String(r.target_resolution_hours),
          escalation_threshold_hours: String(r.escalation_threshold_hours),
          is_active: r.is_active,
          dirty: false,
        };
      }
      setDrafts(newDrafts);
    } catch (err) {
      setLoadError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) void loadRules();
  }, [open, loadRules]);

  // ── Draft mutation ──────────────────────────────────────────────────────

  const updateDraft = useCallback((id: number, patch: Partial<Omit<RuleDraft, "dirty">>) => {
    setDrafts((prev) => {
      const existing = prev[id];
      if (!existing) return prev;
      return { ...prev, [id]: { ...existing, ...patch, dirty: true } };
    });
  }, []);

  // ── Save handler ────────────────────────────────────────────────────────

  const handleSave = useCallback(
    async (rule: DiSlaRule) => {
      const draft = drafts[rule.id];
      if (!draft?.dirty) return;
      const hours = [
        draft.target_response_hours,
        draft.target_resolution_hours,
        draft.escalation_threshold_hours,
      ].map((v) => (/^\d+$/.test(v.trim()) ? Number(v.trim()) : Number.NaN));
      if (hours.some((h) => Number.isNaN(h))) {
        setSaveError(t("sla.invalidHours"));
        return;
      }
      setSavingId(rule.id);
      try {
        const input: SlaRuleUpdateInput = {
          id: rule.id,
          name: rule.name,
          urgency_level: rule.urgency_level,
          target_response_hours: hours[0] as number,
          target_resolution_hours: hours[1] as number,
          escalation_threshold_hours: hours[2] as number,
          is_active: draft.is_active,
          ...(rule.origin_type !== null ? { origin_type: rule.origin_type } : {}),
          ...(rule.asset_criticality_class !== null
            ? { asset_criticality_class: rule.asset_criticality_class }
            : {}),
        };
        setSaveError(null);
        await updateSlaRule(input);
        await loadRules();
      } catch (err) {
        setSaveError(describeAppError(err).title);
      } finally {
        setSavingId(null);
      }
    },
    [drafts, loadRules, t],
  );

  // The cells keep their identity while a field is typed in (it keeps its focus): they read the
  // latest handlers and the saving flag from this ref, and the draft travels with the row.
  const live = useRef({ updateDraft, handleSave, savingId });
  live.current = { updateDraft, handleSave, savingId };

  const lines = useMemo<RuleLine[]>(
    () =>
      rules.flatMap((rule) => {
        const draft = drafts[rule.id];
        return draft ? [{ rule, draft }] : [];
      }),
    [rules, drafts],
  );

  const columns = useMemo<ColumnDef<RuleLine>[]>(
    () => [
      {
        id: "name",
        header: t("sla.columns.name"),
        enableSorting: false,
        meta: { frozen: true },
        cell: ({ row: { original: l } }) => (
          <span className="font-medium" title={l.rule.name}>
            {ruleScope(l.rule)}
          </span>
        ),
      },
      {
        id: "urgency",
        header: t("sla.columns.urgency"),
        enableSorting: false,
        cell: ({ row: { original: l } }) => <UrgencyBadge code={l.rule.urgency_level} />,
      },
      hoursColumn(live, "response", t("sla.columns.response"), "target_response_hours"),
      hoursColumn(live, "resolution", t("sla.columns.resolution"), "target_resolution_hours"),
      hoursColumn(live, "escalation", t("sla.columns.escalation"), "escalation_threshold_hours"),
      {
        id: "active",
        header: t("sla.columns.active"),
        enableSorting: false,
        cell: ({ row: { original: l } }) => (
          <div className="flex items-center gap-f8">
            <Switch
              checked={l.draft.is_active}
              onCheckedChange={(checked) =>
                live.current.updateDraft(l.rule.id, { is_active: checked })
              }
              aria-label={t("sla.columns.active")}
            />
            {/* L1-28: an inactive rule still leaves a target: the urgency scale's. */}
            {!l.draft.is_active && (
              <span className="text-xs text-text-muted">{t("sla.inactiveHint")}</span>
            )}
          </div>
        ),
      },
      {
        id: "save",
        header: () => <span className="sr-only">{t("sla.save")}</span>,
        enableSorting: false,
        enableResizing: false,
        meta: { className: "text-end" },
        cell: ({ row: { original: l } }) => (
          <Button
            variant="outline"
            size="compact"
            disabled={!l.draft.dirty || live.current.savingId === l.rule.id}
            onClick={() => void live.current.handleSave(l.rule)}
          >
            <Save />
            {live.current.savingId === l.rule.id ? t("sla.saving") : t("sla.save")}
          </Button>
        ),
      },
    ],
    [t, ruleScope],
  );

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="max-w-4xl max-h-[85vh] flex flex-col"
        onPointerDownOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{t("sla.title")}</DialogTitle>
          <p className="text-sm text-text-muted">{t("sla.description")}</p>
        </DialogHeader>
        {saveError ? (
          <p className="text-sm text-tone-danger-fg" role="alert">
            {saveError}
          </p>
        ) : null}

        <div className="min-h-0 flex-1 overflow-auto">
          {loadError != null ? (
            <div className="p-f13">
              <ErrorState error={loadError} onRetry={() => void loadRules()} retrying={loading} />
            </div>
          ) : loading ? (
            <p className="p-f13 text-sm text-text-muted">{t("sla.loading")}</p>
          ) : rules.length === 0 ? (
            <EmptyState title={t("sla.empty")} />
          ) : (
            <DataTable
              columns={columns}
              data={lines}
              density="compact"
              paginated={false}
              scrollLabel={t("sla.title")}
              storageKey="di-sla-rules"
            />
          )}
        </div>

        {/* The "?" comes after Close in the focus order (shown first with `order-first`): a dialog
            focuses its first control when it opens, and that must not pop the help open. */}
        <DialogFooter className="items-center sm:justify-between sm:space-x-0">
          <Button variant="outline" onClick={onClose}>
            {t("sla.close")}
          </Button>
          <HelpHint label={t("sla.title")} side="top" className="order-first">
            <p>{t("sla.scaleHint")}</p>
            <p>{t("sla.escalationHint")}</p>
          </HelpHint>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
