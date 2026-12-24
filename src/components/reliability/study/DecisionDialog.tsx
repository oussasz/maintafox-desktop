/**
 * Record a decision of a reliability study: what is decided, how it is carried out (new PM plan
 * version with another interval, one-off or modification work order), why, and who approves it.
 * The evidence (fit, costs) is taken from the study by the backend when the decision is recorded.
 *
 * With `revising`, the proposer edits a proposed decision: the corrected decision is recorded and
 * the previous one is withdrawn with the reason given (a decision never changes once proposed).
 * Nothing is chosen in advance: no work-order type, no plan unless the study's analysis names one.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { EntityFormDialog, EntityFormFooter } from "@/components/entity-form";
import { FormField } from "@/components/ui/FormField";
import { ErrorState } from "@/components/ui/data-state";
import { DecimalField } from "@/components/ui/decimal-field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { woTypeLabel } from "@/components/wo/use-wo-type-labels";
import { useFormatters } from "@/hooks/use-formatters";
import { useSession } from "@/hooks/use-session";
import {
  type CreateDecisionInput,
  type DecisionKind,
  type PmPlanCandidate,
  type ReliabilityStudy,
  type StudyDecision,
  createReliabilityStudyDecision,
  getReliabilityStudyLifeAnalysis,
  listReliabilityDecisionApprovers,
  reviseReliabilityStudyDecision,
} from "@/services/reliability-study-service";
import { listWorkOrderTypes } from "@/services/wo-service";
import type { WorkOrderTypeOption } from "@shared/ipc-types";

/** Select value of "no approver designated" (a Select item cannot have an empty value). */
const ANY_APPROVER = "__any__";

export interface DecisionPrefill {
  kind: DecisionKind;
  pmPlanId: number | null;
  intervalHours: number | null;
  plannedCost: number | null;
  failureCost: number | null;
  title: string;
  /** FMECA row and RCM decision the decision comes from (steps 3 and 4). */
  fmecaItemId?: number | null;
  rcmDecisionId?: number | null;
}

const KINDS: DecisionKind[] = ["pm_interval", "one_off_wo", "modification_wo"];

const isKind = (k: string): k is DecisionKind => (KINDS as string[]).includes(k);

export function DecisionDialog({
  open,
  onOpenChange,
  study,
  prefill,
  revising = null,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  study: ReliabilityStudy;
  prefill: DecisionPrefill | null;
  /** A proposed decision its proposer edits. */
  revising?: StudyDecision | null;
  onCreated: () => void;
}) {
  const { t, i18n } = useTranslation("reliability");
  const { formatNumber } = useFormatters();
  const { info } = useSession();
  const me = info?.user_id ?? null;
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<DecisionKind>("pm_interval");
  const [plans, setPlans] = useState<PmPlanCandidate[]>([]);
  const [planId, setPlanId] = useState<number | null>(null);
  const [interval, setInterval] = useState<number | null>(null);
  const [equipmentId, setEquipmentId] = useState<number | null>(null);
  const [woTypes, setWoTypes] = useState<WorkOrderTypeOption[]>([]);
  const [woType, setWoType] = useState("");
  const [approvers, setApprovers] = useState<{ user_id: number; display_name: string }[]>([]);
  const [approver, setApprover] = useState<number | null>(null);
  const [justification, setJustification] = useState("");
  const [reason, setReason] = useState("");
  /** Time basis of the study's analysis: the unit the interval is typed in. */
  const [basis, setBasis] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** The plans, types or approvers could not be loaded: shown with a retry, never an empty form. */
  const [loadError, setLoadError] = useState<unknown>(null);
  const [loadRun, setLoadRun] = useState(0);

  useEffect(() => {
    if (!open) return;
    setLoadError(null);
    const r = revising;
    setTitle(r?.title ?? prefill?.title ?? "");
    setKind(r && isKind(r.action_kind) ? r.action_kind : (prefill?.kind ?? "pm_interval"));
    setInterval(r ? r.proposed_interval_hours : (prefill?.intervalHours ?? null));
    setEquipmentId(
      r?.equipment_id ??
        (study.assets.length === 1 ? (study.assets[0]?.equipment_id ?? null) : null),
    );
    setJustification(r?.justification ?? "");
    setReason("");
    setApprover(r?.approver_id ?? null);
    let cancelled = false;
    void (async () => {
      try {
        const [a, types, people] = await Promise.all([
          getReliabilityStudyLifeAnalysis({
            study_id: study.id,
            planned_cost: prefill?.plannedCost ?? r?.evidence.planned_cost ?? null,
            failure_cost: prefill?.failureCost ?? r?.evidence.failure_cost ?? null,
            pm_plan_id: prefill?.pmPlanId ?? r?.pm_plan_id ?? null,
          }),
          listWorkOrderTypes(),
          listReliabilityDecisionApprovers(),
        ]);
        if (cancelled) return;
        const usable = a.pm_plans.filter((p) => p.interval_hours != null);
        setPlans(usable);
        setBasis(a.effective_time_basis);
        // The plan of the decision or of the study's life analysis; otherwise the analyst chooses.
        setPlanId(r?.pm_plan_id ?? prefill?.pmPlanId ?? a.selected_pm_plan_id ?? null);
        setWoTypes(types.filter((x) => x.is_active));
        // The work-order type is chosen by the analyst: none is preset (an edit keeps its own).
        setWoType(r?.wo_type_code ?? "");
        setApprovers(people);
        if (!r && usable.length === 0 && (prefill?.kind ?? "pm_interval") === "pm_interval")
          setKind("one_off_wo");
      } catch (err) {
        if (!cancelled) setLoadError(err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, prefill, revising, study, loadRun]);

  const intervalN = interval ?? Number.NaN;
  const valid =
    loadError == null &&
    title.trim().length > 0 &&
    justification.trim().length > 0 &&
    (revising == null || reason.trim().length > 0) &&
    (kind === "pm_interval"
      ? planId != null && Number.isFinite(intervalN) && intervalN > 0
      : equipmentId != null && woType !== "");

  const submit = async () => {
    if (!valid) return;
    setSaving(true);
    const decision: CreateDecisionInput = {
      study_id: study.id,
      title: title.trim(),
      action_kind: kind,
      pm_plan_id: kind === "pm_interval" ? planId : null,
      proposed_interval_hours: kind === "pm_interval" ? intervalN : null,
      equipment_id: kind === "pm_interval" ? null : equipmentId,
      wo_type_code: kind === "pm_interval" ? null : woType,
      approver_id: approver,
      justification: justification.trim(),
      fmeca_item_id: prefill?.fmecaItemId ?? revising?.fmeca_item_id ?? null,
      rcm_decision_id: prefill?.rcmDecisionId ?? revising?.rcm_decision_id ?? null,
      planned_cost: prefill?.plannedCost ?? revising?.evidence.planned_cost ?? null,
      failure_cost: prefill?.failureCost ?? revising?.evidence.failure_cost ?? null,
    };
    try {
      if (revising) {
        await reviseReliabilityStudyDecision({
          decision_id: revising.id,
          expected_row_version: revising.row_version,
          reason: reason.trim(),
          decision,
        });
      } else {
        await createReliabilityStudyDecision(decision);
      }
      onOpenChange(false);
      onCreated();
    } catch {
      // global IPC toast; the dialog stays open
    } finally {
      setSaving(false);
    }
  };

  const unit = basis === "operating" ? t("rams.units.opHours") : t("rams.units.calHours");
  const plan = plans.find((p) => p.pm_plan_id === planId) ?? null;
  return (
    <EntityFormDialog
      open={open}
      onOpenChange={(o) => !saving && onOpenChange(o)}
      title={revising ? t("rams.decision.reviseTitle") : t("rams.decision.dialogTitle")}
      description={revising ? t("rams.decision.reviseHint") : t("rams.decision.dialogHint")}
      footer={
        <EntityFormFooter
          cancelLabel={t("rams.common.cancel")}
          primaryLabel={revising ? t("rams.decision.reviseSubmit") : t("rams.decision.submit")}
          onCancel={() => onOpenChange(false)}
          cancelDisabled={saving}
          primaryType="button"
          primaryDisabled={!valid}
          primaryLoading={saving}
          onPrimary={() => void submit()}
        />
      }
    >
      {loadError != null ? (
        <ErrorState
          error={loadError}
          title={t("rams.decision.loadError")}
          onRetry={() => setLoadRun((n) => n + 1)}
          className="py-f13"
        />
      ) : null}
      <FormField name="decision-title" label={t("rams.decision.title")}>
        <Input id="decision-title" value={title} onChange={(e) => setTitle(e.target.value)} />
      </FormField>
      <FormField name="decision-kind" label={t("rams.decision.kind")}>
        <Select value={kind} onValueChange={(v) => setKind(v as DecisionKind)}>
          <SelectTrigger id="decision-kind">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {KINDS.map((k) => (
              <SelectItem key={k} value={k} disabled={k === "pm_interval" && plans.length === 0}>
                {t(`rams.decision.kinds.${k}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </FormField>
      {kind === "pm_interval" && plans.length === 0 ? (
        <p className="text-xs text-text-muted">{t("rams.decision.noPlans")}</p>
      ) : null}
      {kind === "pm_interval" ? (
        <div className="field-row grid items-start gap-f13 sm:grid-cols-2">
          <FormField name="decision-plan" label={t("rams.decision.plan")}>
            <Select
              value={planId == null ? "" : String(planId)}
              onValueChange={(v) => setPlanId(v ? Number(v) : null)}
            >
              <SelectTrigger id="decision-plan">
                <SelectValue placeholder={t("rams.decision.choosePlan")} />
              </SelectTrigger>
              <SelectContent>
                {plans.map((p) => (
                  <SelectItem key={p.pm_plan_id} value={String(p.pm_plan_id)}>
                    {t("rams.decision.planOption", {
                      code: p.code,
                      title: p.title,
                      hours: formatNumber(Math.round(p.interval_hours ?? 0)),
                    })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FormField>
          <FormField name="decision-interval" label={t("rams.decision.interval", { unit })}>
            <DecimalField
              id="decision-interval"
              min={0}
              value={interval}
              onValueChange={setInterval}
            />
          </FormField>
          {plan?.interval_unit ? (
            <p className="text-xs text-text-muted sm:col-span-2">
              {t("rams.decision.intervalHint", {
                planUnit: t(`rams.units.interval.${plan.interval_unit}`),
              })}
            </p>
          ) : null}
        </div>
      ) : (
        <div className="field-row grid items-start gap-f13 sm:grid-cols-2">
          <FormField name="decision-equipment" label={t("rams.decision.equipment")}>
            <Select
              value={equipmentId == null ? "" : String(equipmentId)}
              onValueChange={(v) => setEquipmentId(v ? Number(v) : null)}
            >
              <SelectTrigger id="decision-equipment">
                <SelectValue placeholder={t("rams.decision.chooseEquipment")} />
              </SelectTrigger>
              <SelectContent>
                {study.assets.map((a) => (
                  <SelectItem key={a.equipment_id} value={String(a.equipment_id)}>
                    {`${a.asset_code} · ${a.asset_name}`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FormField>
          <FormField name="decision-wo-type" label={t("rams.decision.woType")}>
            <Select value={woType} onValueChange={setWoType}>
              <SelectTrigger id="decision-wo-type">
                <SelectValue placeholder={t("rams.decision.chooseWoType")} />
              </SelectTrigger>
              <SelectContent>
                {woTypes.map((w) => (
                  <SelectItem key={w.code} value={w.code}>
                    {woTypeLabel(w, i18n.language)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FormField>
        </div>
      )}
      <FormField
        name="decision-approver"
        label={t("rams.decision.approver")}
        description={approver == null ? t("rams.decision.approverHint") : undefined}
      >
        <Select
          value={approver == null ? ANY_APPROVER : String(approver)}
          onValueChange={(v) => setApprover(v === ANY_APPROVER ? null : Number(v))}
        >
          <SelectTrigger id="decision-approver">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY_APPROVER}>{t("rams.decision.anyApprover")}</SelectItem>
            {/* The proposer cannot approve their own decision: they are not offered. */}
            {approvers
              .filter((a) => a.user_id !== me)
              .map((a) => (
                <SelectItem key={a.user_id} value={String(a.user_id)}>
                  {a.display_name}
                </SelectItem>
              ))}
          </SelectContent>
        </Select>
      </FormField>
      <FormField name="decision-justification" label={t("rams.decision.justification")}>
        <Textarea
          id="decision-justification"
          rows={3}
          value={justification}
          placeholder={t("rams.decision.justificationHint")}
          aria-required
          onChange={(e) => setJustification(e.target.value)}
        />
      </FormField>
      {revising ? (
        <FormField name="decision-reason" label={t("rams.decision.reviseReason")}>
          <Textarea
            id="decision-reason"
            rows={2}
            value={reason}
            aria-required
            onChange={(e) => setReason(e.target.value)}
          />
        </FormField>
      ) : null}
    </EntityFormDialog>
  );
}
