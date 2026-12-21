/**
 * The "Ishikawa" document of the study workspace: the root-cause diagram of an equipment of the
 * study fills the middle of the frame (the diagram editor keeps its own toolbar: add a cause, save,
 * turn a cause into an FMECA row or a work order), the study's equipment are the buttons of the
 * left rail (shown when the study has more than one) and the equipment facts and the study scope
 * are the tabs of the panel on the right. A cause can become a row of the study FMECA: the row form
 * opens here, on the worksheet of the study. Same data, commands and rights as the step this
 * replaced; nothing new is stored (the diagram saves itself as before).
 */
import { Factory, MousePointer2 } from "lucide-react";
import { type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { IshikawaDiagramCanvas } from "@/components/reliability/IshikawaDiagramCanvas";
import { type FmecaDraft, FmecaItemDialog } from "@/components/reliability/study/FmecaItemDialog";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { cn } from "@/lib/utils";
import type { ReliabilityStudy } from "@/services/reliability-study-service";

import { IshikawaPanel } from "./IshikawaPanel";
import { blankDraft } from "./fmeca-doc";
import { useFmecaWorksheet } from "./useFmecaWorksheet";
import { useIshikawaEquipment } from "./useIshikawaEquipment";

const RAIL_BUTTON =
  "inline-flex w-full flex-col items-center gap-f3 rounded-card px-f3 py-f5 text-text-secondary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-f21 [&_svg]:stroke-[1.6]";

export function IshikawaWorkspace({
  study,
  scope,
}: {
  study: ReliabilityStudy;
  /** The study's scope card, built by the page; shown in the "Étude" tab. */
  scope: ReactNode;
}) {
  const { t } = useTranslation("reliability");
  const fm = useFmecaWorksheet(study);
  const eq = useIshikawaEquipment(study);
  const ws = fm.ws;

  if (fm.error != null && ws == null) {
    return <ErrorState error={fm.error} onRetry={fm.retry} retrying={fm.loading} />;
  }
  if (ws == null) return <LoadingState />;

  const { asset } = eq;
  const label = (a: { asset_code: string; asset_name: string }) =>
    `${a.asset_code} · ${a.asset_name}`;

  return (
    <>
      <div className="grid min-h-0 flex-1 grid-cols-[55px_minmax(0,1fr)_minmax(377px,30%)]">
        <nav
          aria-label={t("rams.fmeca.rootCauseEquipment")}
          className="flex w-f55 shrink-0 flex-col items-center gap-f3 overflow-y-auto border-r border-surface-border bg-surface-1 px-f3 py-f13"
        >
          <span
            role="img"
            aria-label={t("rams.workspace.doc.palette.select")}
            title={t("rams.workspace.doc.palette.select")}
            className="inline-flex size-f34 shrink-0 items-center justify-center rounded-full bg-primary-bg text-tone-info-fg [&_svg]:size-f21 [&_svg]:stroke-[1.6]"
          >
            <MousePointer2 aria-hidden />
          </span>
          {study.assets.length > 1 ? (
            <>
              <span aria-hidden className="my-f5 h-px w-f21 shrink-0 bg-surface-border" />
              {study.assets.map((a) => {
                const on = a.equipment_id === asset?.equipment_id;
                return (
                  <button
                    key={a.equipment_id}
                    type="button"
                    aria-pressed={on}
                    title={label(a)}
                    aria-label={label(a)}
                    onClick={() => eq.pick(a.equipment_id)}
                    className={cn(
                      RAIL_BUTTON,
                      on
                        ? "bg-primary-bg text-tone-info-fg"
                        : "hover:bg-surface-2 hover:text-text-primary",
                    )}
                  >
                    <Factory aria-hidden />
                    <span className="w-full truncate text-center text-[10px] leading-none">
                      {a.asset_code}
                    </span>
                  </button>
                );
              })}
            </>
          ) : null}
        </nav>
        <section
          aria-label={asset ? t("rams.workspace.ishikawa.canvas", { asset: label(asset) }) : ""}
          className="min-h-0 min-w-0 overflow-hidden"
        >
          {asset ? (
            <IshikawaDiagramCanvas
              key={asset.equipment_id}
              equipmentId={asset.equipment_id}
              fill
              {...(fm.canAnalyze
                ? {
                    onPromoteToFmeca: (link: NonNullable<FmecaDraft["rootCause"]>) =>
                      fm.openDraft(blankDraft(link)),
                  }
                : {})}
              onDirtyChange={eq.setDirty}
            />
          ) : null}
        </section>
        <IshikawaPanel asset={asset} dirty={eq.dirty} canAnalyze={fm.canAnalyze} scope={scope} />
      </div>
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
      <ConfirmDialog
        open={eq.pending != null}
        onOpenChange={(open) => {
          if (!open) eq.cancelSwitch();
        }}
        title={t("governance.unsavedTitle")}
        description={t("governance.unsavedBody")}
        confirmLabel={t("governance.unsavedDiscard")}
        destructive
        onConfirm={eq.confirmSwitch}
      />
    </>
  );
}
