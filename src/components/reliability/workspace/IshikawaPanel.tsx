/**
 * Right panel of the Ishikawa document: the equipment whose diagram is open with a short way of
 * working (Équipement), and the study's scope (Étude). The diagram itself is the canvas in the
 * middle and keeps its own toolbar, so there are no cards and no layout to reset here.
 */
import { type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { StatusChip } from "@/components/ui/status-chip";
import type { ReliabilityStudy } from "@/services/reliability-study-service";

import { DocPanel } from "./DocPanel";

type StudyAsset = ReliabilityStudy["assets"][number];

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)] items-center gap-x-f8">
      <dt className="text-text-muted">{label}</dt>
      <dd className="m-0 min-w-0 break-words text-text-secondary">{children}</dd>
    </div>
  );
}

function EquipmentTab({
  asset,
  dirty,
  canAnalyze,
}: {
  asset: StudyAsset | null;
  dirty: boolean;
  /** The right to analyse: a cause can then become an FMECA row, not only a work order. */
  canAnalyze: boolean;
}) {
  const { t } = useTranslation("reliability");
  return (
    <div className="grid gap-f13 p-f13">
      <div className="grid gap-f5">
        <h3 className="m-0 text-sm font-semibold text-text-primary">
          {t("rams.fmeca.rootCauseTitle")}
        </h3>
        <p className="m-0 text-xs text-text-secondary">{t("rams.fmeca.rootCauseHint")}</p>
      </div>
      {asset ? (
        <section
          aria-label={t("rams.workspace.ishikawa.panel.openDiagram")}
          className="grid gap-f8 rounded-card border border-surface-border bg-surface-0 p-f13"
        >
          <div className="flex items-start justify-between gap-f8">
            <h4 className="m-0 min-w-0 text-sm font-semibold text-text-primary">
              {t("rams.workspace.ishikawa.panel.openDiagram")}
            </h4>
            {dirty ? <StatusChip tone="warning" label={t("governance.unsaved")} /> : null}
          </div>
          <dl className="m-0 grid gap-f5 text-xs">
            <Fact label={t("rams.workspace.ishikawa.panel.code")}>
              <span className="font-mono">{asset.asset_code}</span>
            </Fact>
            <Fact label={t("rams.workspace.ishikawa.panel.name")}>{asset.asset_name}</Fact>
            <Fact label={t("rams.workspace.ishikawa.panel.class")}>{asset.class_name || "—"}</Fact>
          </dl>
        </section>
      ) : null}
      <ul className="m-0 grid list-disc gap-f5 pl-f21 text-xs text-text-secondary">
        <li>{t("rams.workspace.ishikawa.panel.hintAdd")}</li>
        <li>
          {canAnalyze
            ? t("rams.workspace.ishikawa.panel.hintPromote")
            : t("rams.workspace.ishikawa.panel.hintPromoteWoOnly")}
        </li>
      </ul>
    </div>
  );
}

export function IshikawaPanel({
  asset,
  dirty,
  canAnalyze,
  scope,
}: {
  /** The equipment whose diagram is open. */
  asset: StudyAsset | null;
  dirty: boolean;
  canAnalyze: boolean;
  /** The study's scope card, built by the page; shown in the "Étude" tab. */
  scope: ReactNode;
}) {
  const { t } = useTranslation("reliability");
  return (
    <DocPanel
      // No card or note to change on this document: the panel has no inspector.
      editable={false}
      tabs={[
        {
          key: "equipment",
          label: t("rams.workspace.ishikawa.panel.equipment"),
          body: <EquipmentTab asset={asset} dirty={dirty} canAnalyze={canAnalyze} />,
        },
        {
          key: "study",
          label: t("rams.workspace.ishikawa.panel.study"),
          body: <div className="p-f13">{scope}</div>,
        },
      ]}
    />
  );
}
