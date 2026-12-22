/**
 * Follow-up of an inspection anomaly: a request (DI) or a work order (OT) written from the
 * finding. The title and description are drafted from the real data (checkpoint, equipment,
 * reading, limits, round, technician comment) and stay editable before creation. The person says
 * whether there is a danger to people: required, never pre-selected, never guessed. The created
 * record points back to the anomaly (`source_inspection_anomaly_id`) and the anomaly to it.
 */
import { Loader2 } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { AssetPicker } from "@/components/assets/AssetPicker";
import { LinkedEntityBadge } from "@/components/common/LinkedEntityBadge";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FormField,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
} from "@/components/ui";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { StatusChip } from "@/components/ui/status-chip";
import { woTypeLabel } from "@/components/wo/use-wo-type-labels";
import { toneOf } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import {
  type InspectionCreatedFollowUp,
  getInspectionAnomalyRow,
  routeInspectionAnomalyToDi,
  routeInspectionAnomalyToWo,
} from "@/services/inspection-service";
import { useWorkOrderTypesCatalog } from "@/stores/work-order-types-catalog-store";
import type { AssetSearchResult, InspectionAnomaly, InspectionAnomalyRow } from "@shared/ipc-types";

import { RESULT_TONE, findingResultLabel, followUpDraft } from "./inspection-rules";

export type FollowUpKind = "di" | "wo";

export interface FollowUpCreated {
  kind: FollowUpKind;
  record: InspectionCreatedFollowUp;
  anomaly: InspectionAnomaly;
}

interface InspectionFollowUpDialogProps {
  /** Anomaly to follow up; the dialog is open while it is set. */
  anomalyId: number | null;
  kind: FollowUpKind;
  onClose: () => void;
  onCreated: (created: FollowUpCreated) => void;
}

/**
 * Why this follow-up cannot be created (translation key), or null. Same rules as
 * `inspection::routing`: one follow-up per anomaly; a request and a work order
 * (`GATE_WO_EQUIPMENT_NO_NODE`) both need their equipment installed at a location. The equipment is
 * the checkpoint's, else the one `chosen` in the window (a required field, not a blocker, while
 * nothing is chosen).
 */
export function followUpBlocker(
  row: InspectionAnomalyRow,
  chosen: Pick<AssetSearchResult, "org_node_id"> | null = null,
): string | null {
  if (row.anomaly.linked_di_id != null || row.anomaly.linked_work_order_id != null)
    return "followUp.blocked.alreadyRouted";
  const hasLocation =
    row.asset_id != null ? row.asset_has_location : chosen == null || chosen.org_node_id != null;
  return hasLocation ? null : "followUp.blocked.noLocation";
}

export function InspectionFollowUpDialog({
  anomalyId,
  kind,
  onClose,
  onCreated,
}: InspectionFollowUpDialogProps) {
  const { t, i18n } = useTranslation("inspections");
  const { formatNumber, formatDateTime } = useFormatters();
  const woTypes = useWorkOrderTypesCatalog((s) => s.types);
  const loadWoTypes = useWorkOrderTypesCatalog((s) => s.load);
  const activeWoTypes = useMemo(() => woTypes.filter((w) => w.is_active), [woTypes]);
  const [row, setRow] = useState<InspectionAnomalyRow | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  /** Danger to people; null until the person answers (nothing is pre-selected). */
  const [danger, setDanger] = useState<boolean | null>(null);
  const [woType, setWoType] = useState("");
  const [chosenAsset, setChosenAsset] = useState<AssetSearchResult | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (kind === "wo") void loadWoTypes();
  }, [kind, loadWoTypes]);

  useEffect(() => {
    if (anomalyId == null) return;
    let cancelled = false;
    setRow(null);
    setLoadError(null);
    setSubmitted(false);
    setChosenAsset(null);
    setDanger(null);
    getInspectionAnomalyRow(anomalyId)
      .then((r) => {
        if (cancelled) return;
        setRow(r);
        const draft = followUpDraft(
          r,
          t,
          (v) => formatNumber(v),
          (v) => formatDateTime(v),
        );
        setTitle(draft.title);
        setDescription(draft.description);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(err);
      });
    return () => {
      cancelled = true;
    };
    // The draft is written once per anomaly; formatters and t are stable for a language.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anomalyId, reloadKey]);

  const blocker = row ? followUpBlocker(row, chosenAsset) : null;
  // A checkpoint without equipment: the person says which one the follow-up is about.
  const needsAsset = row != null && row.asset_id == null;
  const assetMissing = needsAsset && chosenAsset == null;
  const effectiveWoType = woType || activeWoTypes[0]?.code || "";
  const titleMissing = title.trim() === "";
  const canSubmit =
    row != null && blocker == null && !busy && (kind === "di" || effectiveWoType !== "");

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    if (!row || !canSubmit || titleMissing || assetMissing || danger == null) return;
    setBusy(true);
    try {
      // The request carries the danger as its safety flag; the work order says it in its text.
      const dangerLine = kind === "wo" && danger ? t("followUp.danger.woLine") : null;
      const text = [description.trim(), dangerLine].filter(Boolean).join("\n");
      const base = {
        anomaly_id: row.anomaly.id,
        expected_row_version: row.anomaly.row_version,
        title: title.trim(),
        description: text || null,
        danger_to_people: danger,
        ...(needsAsset && chosenAsset ? { equipment_id: chosenAsset.id } : {}),
      };
      const [record, anomaly] =
        kind === "di"
          ? await routeInspectionAnomalyToDi(base)
          : await routeInspectionAnomalyToWo({ ...base, type_code: effectiveWoType });
      onCreated({ kind, record, anomaly });
    } catch {
      // The global IPC toast reports the failure (describeAppError); the dialog stays open.
    } finally {
      setBusy(false);
    }
  };

  const unit = row?.measurement_unit ? ` ${row.measurement_unit}` : "";

  return (
    <Dialog open={anomalyId != null} onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <form onSubmit={(e) => void submit(e)} className="space-y-4">
          <DialogHeader>
            <DialogTitle>
              {kind === "di" ? t("followUp.diTitle") : t("followUp.woTitle")}
            </DialogTitle>
            <DialogDescription>{t("followUp.intro")}</DialogDescription>
          </DialogHeader>

          {loadError != null ? (
            <ErrorState error={loadError} onRetry={() => setReloadKey((k) => k + 1)} />
          ) : row == null ? (
            <LoadingState />
          ) : (
            <>
              <dl
                className="grid gap-2 rounded-tile border border-surface-border bg-surface-2 p-3 text-sm sm:grid-cols-2"
                data-testid="follow-up-context"
              >
                <div>
                  <dt className="text-xs text-text-muted">{t("followUp.equipment")}</dt>
                  <dd className="flex flex-wrap items-center gap-1.5">
                    {row.asset_code ? (
                      <>
                        <LinkedEntityBadge
                          entity="asset"
                          code={row.asset_code}
                          entityId={row.asset_id}
                        />
                        <span>{row.asset_name}</span>
                      </>
                    ) : (
                      <span className="text-text-muted">{t("followUp.noEquipment")}</span>
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-text-muted">{t("followUp.checkpoint")}</dt>
                  <dd>
                    <span className="font-mono text-xs">{row.checkpoint_code}</span>{" "}
                    {row.checkpoint_description}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-text-muted">{t("followUp.reading")}</dt>
                  <dd className="flex flex-wrap items-center gap-1.5">
                    {row.numeric_value != null ? (
                      <span className="font-mono">
                        {formatNumber(row.numeric_value)}
                        {unit}
                      </span>
                    ) : null}
                    {row.result_status ? (
                      <StatusChip
                        label={findingResultLabel(t, row.check_type, row.result_status)}
                        tone={toneOf(RESULT_TONE, row.result_status)}
                      />
                    ) : null}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-text-muted">{t("followUp.round")}</dt>
                  <dd>
                    {row.template_name} · {formatDateTime(row.round_scheduled_at)}
                  </dd>
                </div>
              </dl>

              {blocker ? (
                <p
                  role="alert"
                  className="rounded-tile border border-tone-warning-border bg-tone-warning-bg px-3 py-2 text-sm text-tone-warning-fg"
                >
                  {t(blocker)}
                </p>
              ) : null}

              {needsAsset && blocker !== "followUp.blocked.alreadyRouted" ? (
                <FormField
                  name="follow-up-asset"
                  label={t("followUp.chooseEquipment")}
                  description={t("followUp.chooseEquipmentHint")}
                  required
                  error={submitted && assetMissing ? t("schedules.errors.required") : undefined}
                >
                  <AssetPicker id="follow-up-asset" value={chosenAsset} onChange={setChosenAsset} />
                </FormField>
              ) : null}

              <FormField
                name="follow-up-title"
                label={t("followUp.titleLabel")}
                required
                error={submitted && titleMissing ? t("followUp.titleRequired") : undefined}
              >
                <Input
                  id="follow-up-title"
                  value={title}
                  maxLength={200}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </FormField>
              <FormField name="follow-up-description" label={t("followUp.descriptionLabel")}>
                <Textarea
                  aiAssist
                  id="follow-up-description"
                  rows={7}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </FormField>
              <FormField
                name="follow-up-danger"
                label={t("followUp.danger.question")}
                required
                error={submitted && danger == null ? t("followUp.danger.required") : undefined}
              >
                <div
                  role="radiogroup"
                  aria-label={t("followUp.danger.question")}
                  aria-required
                  className="flex gap-4"
                >
                  {([true, false] as const).map((answer) => (
                    <label
                      key={String(answer)}
                      htmlFor={`follow-up-danger-${answer ? "yes" : "no"}`}
                      className="flex items-center gap-2 text-sm"
                    >
                      <input
                        id={`follow-up-danger-${answer ? "yes" : "no"}`}
                        type="radio"
                        name="follow-up-danger"
                        checked={danger === answer}
                        onChange={() => setDanger(answer)}
                      />
                      {t(answer ? "runner.answers.yes" : "runner.answers.no")}
                    </label>
                  ))}
                </div>
                {danger ? (
                  <p role="status" className="text-xs text-tone-warning-fg">
                    {t(kind === "di" ? "followUp.danger.diHint" : "followUp.danger.woHint")}
                  </p>
                ) : null}
              </FormField>
              {kind === "wo" ? (
                <FormField name="follow-up-wo-type" label={t("review.woType")} required>
                  <Select value={effectiveWoType} onValueChange={setWoType}>
                    <SelectTrigger id="follow-up-wo-type">
                      <SelectValue placeholder={t("followUp.woTypePlaceholder")} />
                    </SelectTrigger>
                    <SelectContent>
                      {activeWoTypes.map((w) => (
                        <SelectItem key={w.code} value={w.code}>
                          {woTypeLabel(w, i18n.language)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </FormField>
              ) : null}
            </>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t("followUp.cancel")}
            </Button>
            <Button type="submit" disabled={!canSubmit}>
              {busy ? <Loader2 className="mr-2 animate-spin" aria-hidden /> : null}
              {kind === "di" ? t("followUp.createDi") : t("followUp.createWo")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Success line after a follow-up was created, with the link to the new record. */
export function FollowUpCreatedNotice({ created }: { created: FollowUpCreated }) {
  const { t } = useTranslation("inspections");
  return (
    <p
      role="status"
      className="flex flex-wrap items-center gap-2 rounded-tile border border-tone-success-border bg-tone-success-bg px-3 py-2 text-sm text-tone-success-fg"
      data-testid="follow-up-created"
    >
      {created.kind === "di" ? t("followUp.createdDi") : t("followUp.createdWo")}
      <LinkedEntityBadge
        entity={created.kind === "di" ? "di" : "work_order"}
        code={created.record.code}
        entityId={created.record.id}
        title={created.record.title}
      />
    </p>
  );
}
