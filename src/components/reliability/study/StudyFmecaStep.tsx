/**
 * Root-cause diagrams (Ishikawa) of the study equipment. A cause of a diagram can become a row of
 * the study FMECA: the row form opens here, on the worksheet of the study. (The FMECA worksheet
 * itself is the canvas of `workspace/FmecaWorkspace`.)
 */
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { IshikawaDiagramCanvas } from "@/components/reliability/IshikawaDiagramCanvas";
import { blankDraft } from "@/components/reliability/workspace/fmeca-doc";
import { useFmecaWorksheet } from "@/components/reliability/workspace/useFmecaWorksheet";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import type { ReliabilityStudy } from "@/services/reliability-study-service";

import { type FmecaDraft, FmecaItemDialog } from "./FmecaItemDialog";
import { RAMS_SELECT_CLASS, RamsCard } from "./rams-ui";

export function StudyFmecaStep({ study }: { study: ReliabilityStudy }) {
  const fm = useFmecaWorksheet(study);
  const ws = fm.ws;
  if (fm.error != null && ws == null) {
    return <ErrorState error={fm.error} onRetry={fm.retry} retrying={fm.loading} />;
  }
  if (ws == null) return <LoadingState />;
  return (
    <div className="grid gap-4">
      <RootCausePanel
        study={study}
        {...(fm.canAnalyze
          ? {
              onPromoteToFmeca: (link: NonNullable<FmecaDraft["rootCause"]>) =>
                fm.openDraft(blankDraft(link)),
            }
          : {})}
      />
      {fm.draft ? (
        <FmecaItemDialog
          open
          onOpenChange={(o) => !o && fm.closeDraft()}
          studyId={study.id}
          worksheet={ws}
          draft={fm.draft}
          onSaved={fm.saved}
        />
      ) : null}
    </div>
  );
}

/** Ishikawa root-cause diagrams of the study equipment (former governance screen). */
function RootCausePanel({
  study,
  onPromoteToFmeca,
}: {
  study: ReliabilityStudy;
  /** Opens this study's FMECA form for a diagram cause; absent without the right to analyse. */
  onPromoteToFmeca?: (link: NonNullable<FmecaDraft["rootCause"]>) => void;
}) {
  const { t } = useTranslation("reliability");
  const [equipmentId, setEquipmentId] = useState<number | null>(
    study.assets[0]?.equipment_id ?? null,
  );
  const options = useMemo(() => study.assets, [study.assets]);
  /** The open diagram holds moves, links or deletions not saved yet. */
  const [diagramDirty, setDiagramDirty] = useState(false);
  /** Equipment picked while the open diagram has unsaved changes (asks before dropping them). */
  const [pendingEquipmentId, setPendingEquipmentId] = useState<number | null>(null);
  const pickEquipment = (id: number) => {
    if (id === equipmentId) return;
    if (diagramDirty) setPendingEquipmentId(id);
    else setEquipmentId(id);
  };
  return (
    <RamsCard
      title={t("rams.fmeca.rootCauseTitle")}
      help={t("rams.fmeca.rootCauseHint")}
      actions={
        options.length > 1 ? (
          <label className="flex items-center gap-2 text-xs text-text-secondary">
            {t("rams.fmeca.rootCauseEquipment")}
            <select
              className={RAMS_SELECT_CLASS}
              value={equipmentId ?? ""}
              onChange={(e) => pickEquipment(Number(e.target.value))}
            >
              {options.map((a) => (
                <option key={a.equipment_id} value={a.equipment_id}>
                  {`${a.asset_code} · ${a.asset_name}`}
                </option>
              ))}
            </select>
          </label>
        ) : null
      }
    >
      {equipmentId != null ? (
        <div className="h-[900px] overflow-hidden rounded-tile border border-surface-border">
          <IshikawaDiagramCanvas
            key={equipmentId}
            equipmentId={equipmentId}
            {...(onPromoteToFmeca ? { onPromoteToFmeca } : {})}
            onDirtyChange={setDiagramDirty}
          />
        </div>
      ) : null}
      <ConfirmDialog
        open={pendingEquipmentId != null}
        onOpenChange={(open) => {
          if (!open) setPendingEquipmentId(null);
        }}
        title={t("governance.unsavedTitle")}
        description={t("governance.unsavedBody")}
        confirmLabel={t("governance.unsavedDiscard")}
        destructive
        onConfirm={() => {
          if (pendingEquipmentId != null) setEquipmentId(pendingEquipmentId);
        }}
      />
    </RamsCard>
  );
}
