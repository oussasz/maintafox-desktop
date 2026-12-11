/**
 * Study step 5 — system model: reliability block diagram and fault tree fed by the study (fit,
 * recorded MTBF of the study equipment, or typed values), and the advanced tools. Opening the step
 * writes nothing; "Enregistrer le modèle" stores both models with the study.
 */
import { Save } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { DecimalField } from "@/components/ui/decimal-field";
import { EmptyState } from "@/components/ui/empty-state";
import { mfLayout } from "@/design-system/tokens";
import { useFormatters } from "@/hooks/use-formatters";
import { cn } from "@/lib/utils";
import {
  type FtResult,
  type FtSpec,
  type RbdResult,
  type RbdSpec,
  type SystemModel,
  evaluateReliabilityStudyFaultTree,
  evaluateReliabilityStudyRbd,
  getReliabilityStudySystemModel,
  saveReliabilityStudySystemModel,
} from "@/services/reliability-model-service";
import type { ReliabilityStudy } from "@/services/reliability-study-service";
import { P } from "@shared/rbac/permissions.generated";

import { AdvancedTools } from "./AdvancedTools";
import { AvailabilityMarkovTool } from "./AvailabilityMarkovTool";
import { RedundancyPetriTool } from "./RedundancyPetriTool";
import { SilTool } from "./SilTool";
import { serializeSource } from "./SourceFields";
import { SystemFtaEditor } from "./SystemFtaEditor";
import { SystemRbdEditor, newNodeId } from "./SystemRbdEditor";
import { RamsReadOnlyNote, useRamsRight } from "./rams-ui";
type Tab = "rbd" | "fta" | "markov" | "petri" | "sil" | "advanced";

const HOURS_PER_YEAR = 8760;

function cleanRbd(spec: RbdSpec): RbdSpec {
  return { ...spec, nodes: spec.nodes.map((n) => ({ ...n, source: serializeSource(n.source) })) };
}
function cleanFt(spec: FtSpec): FtSpec {
  return { ...spec, nodes: spec.nodes.map((n) => ({ ...n, source: serializeSource(n.source) })) };
}

export function StudySystemStep({
  study,
  editable,
  only,
}: {
  study: ReliabilityStudy;
  editable: boolean;
  /**
   * Shows one tool only (the study workspace hosts the diagram itself, and saves it): the
   * switch between tools is hidden and the diagram is neither evaluated nor saved here.
   */
  only?: "fta" | "markov" | "petri" | "advanced" | "sil";
}) {
  const { t } = useTranslation("reliability");
  const { formatNumber } = useFormatters();
  const { can, reasonFor } = useRamsRight();
  const [model, setModel] = useState<SystemModel | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<Tab>(only ?? "rbd");
  const [mission, setMission] = useState<number | null>(null);
  const [rbd, setRbd] = useState<RbdSpec | null>(null);
  const [fta, setFta] = useState<FtSpec | null>(null);
  const [rbdSel, setRbdSel] = useState<string | null>(null);
  const [ftaSel, setFtaSel] = useState<string | null>(null);
  const [rbdResult, setRbdResult] = useState<RbdResult | null>(null);
  const [rbdError, setRbdError] = useState<unknown>(null);
  const [ftaError, setFtaError] = useState<unknown>(null);
  const [ftaResult, setFtaResult] = useState<FtResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const m = await getReliabilityStudySystemModel(study.id);
      setModel(m);
      setMission(m.mission_hours ?? null);
      setRbd(m.rbd?.spec ?? null);
      setFta(m.fta?.spec ?? null);
      setRbdSel(m.rbd?.spec.root_id ?? null);
      setFtaSel(m.fta?.spec.top_id ?? null);
      setDirty(false);
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, [study.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const missionN = mission ?? Number.NaN;
  const missionOk = Number.isFinite(missionN) && missionN > 0;

  useEffect(() => {
    if (!rbd || !missionOk || only) {
      setRbdResult(null);
      return;
    }
    const h = setTimeout(() => {
      void evaluateReliabilityStudyRbd({
        study_id: study.id,
        mission_hours: missionN,
        spec: cleanRbd(rbd),
      })
        .then((r) => {
          setRbdResult(r);
          setRbdError(null);
        })
        .catch((e: unknown) => {
          // Shown in the results card (it read "computing…" forever).
          setRbdResult(null);
          setRbdError(e);
        });
    }, 300);
    return () => clearTimeout(h);
  }, [rbd, missionN, missionOk, study.id, only]);

  useEffect(() => {
    if (!fta || !missionOk) {
      setFtaResult(null);
      return;
    }
    const h = setTimeout(() => {
      void evaluateReliabilityStudyFaultTree({
        study_id: study.id,
        mission_hours: missionN,
        spec: cleanFt(fta),
      })
        .then((r) => {
          setFtaResult(r);
          setFtaError(null);
        })
        .catch((e: unknown) => {
          setFtaResult(null);
          setFtaError(e);
        });
    }, 300);
    return () => clearTimeout(h);
  }, [fta, missionN, missionOk, study.id]);

  if (error != null && model == null)
    return <ErrorState error={error} onRetry={() => void load()} retrying={loading} />;
  if (model == null) return <LoadingState />;

  // Availability models and the SIF save on their own, apart from the mission and the diagrams.
  if (only === "markov" || only === "petri" || only === "sil") {
    const Tool =
      only === "markov" ? AvailabilityMarkovTool : only === "petri" ? RedundancyPetriTool : SilTool;
    return (
      <Tool study={study} model={model} editable={editable && model.editable} onSaved={setModel} />
    );
  }

  const canEdit = editable && model.editable && can(P.RAM_ANALYZE);
  /** The save button stays visible on an open model; without the right it says what is missing. */
  const showSave =
    canEdit || (!can(P.RAM_ANALYZE) && model.editable && study.status !== "archived");
  const fit = model.fit;

  const startRbdFromEquipment = () => {
    const root = newNodeId("s");
    const blocks = study.assets.map((a) => ({
      id: newNodeId("b"),
      label: a.asset_code,
      node_type: "block" as const,
      children: [],
      k: null,
      source: fit
        ? ({ kind: "study_fit" } as const)
        : ({ kind: "equipment_history", equipment_id: a.equipment_id } as const),
      group: a.class_name,
      mttr_hours: null,
    }));
    setRbd({
      root_id: root,
      nodes: [
        {
          id: root,
          label: t("rams.system.newSystem"),
          // Series by default: the line stops when any of its machines stops (UX L2-34). The user
          // switches a group to parallel when machines really back each other up.
          node_type: "series",
          children: blocks.map((b) => b.id),
          k: null,
          source: null,
          group: null,
          mttr_hours: null,
        },
        ...blocks,
      ],
    });
    setRbdSel(root);
    setDirty(true);
  };
  const startEmptyRbd = () => {
    const root = newNodeId("s");
    setRbd({
      root_id: root,
      nodes: [
        {
          id: root,
          label: t("rams.system.newSystem"),
          node_type: "series",
          children: [],
          k: null,
          source: null,
          group: null,
          mttr_hours: null,
        },
      ],
    });
    setRbdSel(root);
    setDirty(true);
  };
  const startFta = () => {
    const top = newNodeId("g");
    setFta({
      top_id: top,
      nodes: [
        { id: top, label: t("rams.system.newTop"), node_type: "or", inputs: [], source: null },
      ],
    });
    setFtaSel(top);
    setDirty(true);
  };

  const save = async () => {
    if (!missionOk) return;
    setSaving(true);
    try {
      const m = await saveReliabilityStudySystemModel({
        study_id: study.id,
        mission_hours: missionN,
        // The stored workspace diagram is kept when none is sent.
        rbd: rbd && !only ? cleanRbd(rbd) : null,
        fta: fta ? cleanFt(fta) : null,
      });
      setModel(m);
      setDirty(false);
    } catch {
      // global IPC toast (incomplete model)
    } finally {
      setSaving(false);
    }
  };
  const incomplete =
    (!only && rbd != null && (rbdResult?.issues.length ?? 1) > 0) ||
    (fta != null && (ftaResult?.issues.length ?? 1) > 0);

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {only ? (
          <span />
        ) : (
          <div
            className="inline-flex h-f34 items-center rounded-control border border-surface-border bg-surface-1 p-f3"
            role="group"
            aria-label={t("rams.system.tool")}
          >
            {(["rbd", "fta", "advanced"] as Tab[]).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={tab === k}
                onClick={() => setTab(k)}
                className={cn(
                  "h-full rounded-control px-3 text-sm",
                  tab === k ? "bg-primary text-white" : "text-text-secondary hover:bg-surface-2",
                )}
              >
                {t(`rams.system.tab.${k}`)}
              </button>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid gap-1 text-xs font-medium text-text-secondary">
            {t("rams.system.mission", {
              unit:
                model.time_basis === "operating"
                  ? t("rams.units.opHours")
                  : t("rams.units.calHours"),
            })}
            <DecimalField
              className="w-36"
              min={0}
              value={mission}
              aria-invalid={mission != null && !missionOk ? true : undefined}
              onValueChange={(v) => {
                setMission(v);
                setDirty(true);
              }}
            />
          </label>
          <Button
            variant="outline"
            onClick={() => {
              setMission(HOURS_PER_YEAR);
              setDirty(true);
            }}
          >
            {t("rams.system.oneYear", { hours: formatNumber(HOURS_PER_YEAR) })}
          </Button>
          {showSave ? (
            <Button
              className={mfLayout.primaryAction}
              disabled={
                !can(P.RAM_ANALYZE) ||
                !missionOk ||
                saving ||
                !dirty ||
                incomplete ||
                (only ? fta == null : rbd == null && fta == null)
              }
              title={
                reasonFor(P.RAM_ANALYZE) ??
                (incomplete ? t("rams.system.saveIncomplete") : undefined)
              }
              onClick={() => void save()}
            >
              <Save aria-hidden />
              {t("rams.system.save")}
            </Button>
          ) : null}
        </div>
      </div>
      {showSave && !can(P.RAM_ANALYZE) ? <RamsReadOnlyNote right={P.RAM_ANALYZE} /> : null}
      {!missionOk && tab !== "advanced" ? (
        <p className="text-sm text-text-muted">{t("rams.system.missionNeeded")}</p>
      ) : null}
      {tab === "rbd" ? (
        rbd ? (
          <SystemRbdEditor
            spec={rbd}
            onChange={(s) => {
              setRbd(s);
              setDirty(true);
            }}
            selected={rbdSel}
            onSelect={setRbdSel}
            result={missionOk ? rbdResult : null}
            evalError={missionOk ? rbdError : null}
            equipment={model.equipment}
            fit={fit}
            editable={canEdit}
          />
        ) : (
          <EmptyState
            title={t("rams.system.noRbdTitle")}
            description={t("rams.system.noRbdBody")}
            {...(canEdit
              ? {
                  actionLabel: t("rams.system.startFromEquipment"),
                  onAction: startRbdFromEquipment,
                }
              : {})}
          />
        )
      ) : null}
      {tab === "rbd" && !rbd && canEdit ? (
        <div className="flex justify-center">
          <Button variant="ghost" onClick={startEmptyRbd}>
            {t("rams.system.startEmpty")}
          </Button>
        </div>
      ) : null}
      {tab === "fta" ? (
        fta ? (
          <SystemFtaEditor
            spec={fta}
            onChange={(s) => {
              setFta(s);
              setDirty(true);
            }}
            selected={ftaSel}
            onSelect={setFtaSel}
            result={missionOk ? ftaResult : null}
            evalError={missionOk ? ftaError : null}
            equipment={model.equipment}
            fit={fit}
            editable={canEdit}
          />
        ) : (
          <EmptyState
            title={t("rams.system.noFtaTitle")}
            description={t("rams.system.noFtaBody")}
            {...(canEdit ? { actionLabel: t("rams.system.startFta"), onAction: startFta } : {})}
          />
        )
      ) : null}
      {tab === "advanced" ? (
        <AdvancedTools
          studyId={study.id}
          rbd={rbd ? cleanRbd(rbd) : null}
          missionHours={missionOk ? missionN : null}
          equipment={model.equipment}
        />
      ) : null}
    </div>
  );
}
