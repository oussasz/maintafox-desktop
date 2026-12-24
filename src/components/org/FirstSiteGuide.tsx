/**
 * "Votre premier site": the next click, one at a time, until the site of a new company is in
 * service. Only for who sets up the plant and while it has no site (`get_first_steps`); it blocks
 * nothing and can be closed.
 */
import { ArrowRight, Loader2, X } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { firstStepsOnHome } from "@/components/guidance/guidance-rules";
import { orgErrorText } from "@/components/org/org-display";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  forkOrgDraftFromPublished,
  listOrgNodeTypes,
  listOrgRelationshipRules,
} from "@/services/org-service";
import { useGuidanceStore } from "@/stores/guidance-store";
import { isOrgStructureDesignMode, useOrgDesignerStore } from "@/stores/org-designer-store";

import { PublishDraftButton } from "./OrgDesignerLifecycleBar";
import {
  type DraftSchema,
  FIRST_SITE_PLACE,
  FIRST_SITE_STEPS,
  type FirstSiteStep,
  firstSiteOf,
  nextSiteStep,
  prepareLevels,
} from "./first-site";

export interface FirstSiteGuideProps {
  /** Opens the ordinary window that adds a unit, under the company. */
  onAddSite: (companyNodeId: number) => void;
  /** Levels or rules were added to the draft: the tree and the checks are read again. */
  onLevelsChanged: () => Promise<void>;
  /** The step on the screen, null without the guide: what is below does not repeat it. */
  onStepShown: (step: FirstSiteStep | null) => void;
}

export function FirstSiteGuide({ onAddSite, onLevelsChanged, onStepShown }: FirstSiteGuideProps) {
  const { t } = useTranslation("org");
  const snapshot = useOrgDesignerStore((s) => s.snapshot);
  const workspaceMode = useOrgDesignerStore((s) => s.workspaceMode);
  const setWorkspaceMode = useOrgDesignerStore((s) => s.setWorkspaceMode);
  const loadSnapshot = useOrgDesignerStore((s) => s.loadSnapshot);
  const status = useGuidanceStore((s) => s.status);
  const person = useGuidanceStore((s) => s.person);

  const [schema, setSchema] = useState<DraftSchema | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ step: FirstSiteStep; text: string } | null>(null);
  const [closed, setClosed] = useState(false);
  /** The last step shown: kept while the next one is being read, so that nothing jumps. */
  const last = useRef<FirstSiteStep | null>(null);

  const noSiteYet = status?.list?.site?.done === false;
  const wanted = noSiteYet && (status.new_plant || firstStepsOnHome(status, person));
  const draftId = snapshot?.draft_model_id ?? null;
  const inService = snapshot?.active_model_id ?? null;

  // Another organisation is in service: the first steps are read again.
  useEffect(() => {
    if (inService !== null) void useGuidanceStore.getState().refreshStatus();
  }, [inService]);

  // With every new snapshot: a level or a rule added by hand counts too.
  useEffect(() => {
    if (!wanted || draftId === null || !snapshot) return;
    let gone = false;
    Promise.all([listOrgNodeTypes(draftId), listOrgRelationshipRules(draftId)])
      .then(([types, rules]) => {
        if (!gone) setSchema({ modelId: draftId, types, rules });
      })
      // The global notification says it; the ordinary screen stays usable.
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [wanted, draftId, snapshot]);

  const next = snapshot
    ? nextSiteStep(snapshot, isOrgStructureDesignMode(snapshot, workspaceMode), schema)
    : null;
  const offered = !closed && (next === "done" ? last.current !== null : wanted);
  if (offered && next !== null) last.current = next;
  const step = offered && snapshot ? last.current : null;

  // Before the screen is painted: the same command is never seen twice, even for an instant.
  useLayoutEffect(() => {
    onStepShown(step);
  }, [onStepShown, step]);

  if (!snapshot || step === null) return null;

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError({ step, text: orgErrorText(e) });
    } finally {
      setBusy(false);
    }
  };
  const company = snapshot.nodes.find((n) => n.parent_id === null);

  const waiting = busy || next === null;
  const act = (label: string, onClick: () => void, mark?: string): ReactNode => (
    // Not `disabled`: that would drop the keyboard focus between two steps.
    <Button
      type="button"
      aria-disabled={waiting}
      className={cn(waiting && "opacity-60")}
      onClick={waiting ? undefined : onClick}
      data-guide={mark}
    >
      {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
      {label}
      {busy ? null : <ArrowRight aria-hidden />}
    </Button>
  );
  const actions: Record<FirstSiteStep, () => ReactNode> = {
    draft: () =>
      act(
        t("firstSite.draft.action"),
        () => {
          void run(async () => {
            await forkOrgDraftFromPublished(null);
            await loadSnapshot();
          });
        },
        "org-draft",
      ),
    openDraft: () => act(t("firstSite.openDraft.action"), () => setWorkspaceMode("draft")),
    levels: () =>
      act(t("firstSite.levels.action"), () => {
        if (!schema) return;
        void run(async () => {
          try {
            await prepareLevels(schema, {
              site: t("firstSite.level.site"),
              workshop: t("firstSite.level.workshop"),
              line: t("firstSite.level.line"),
            });
          } finally {
            // Half done or done, the screen shows what is there.
            await onLevelsChanged();
          }
        });
      }),
    site: () => act(t("firstSite.site.action"), () => company && onAddSite(company.node_id)),
    publish: () => (draftId === null ? null : <PublishDraftButton draftModelId={draftId} />),
    done: () => <BackToFirstSteps label={t("firstSite.done.action")} />,
  };
  const place = step === "done" ? FIRST_SITE_STEPS : FIRST_SITE_PLACE[step];

  return (
    <section
      aria-labelledby="first-site-title"
      data-testid="first-site-guide"
      className="mx-6 mt-3 flex shrink-0 flex-wrap items-center gap-x-f21 gap-y-f8 rounded-card bg-surface-1 px-f21 py-f13 shadow-soft"
    >
      <div className="min-w-[16rem] flex-1">
        <div className="flex flex-wrap items-center gap-x-f13 gap-y-f3">
          <h2 id="first-site-title" className="text-sm font-semibold text-text-primary">
            {t("firstSite.title")}
          </h2>
          <span
            role="img"
            aria-label={t("firstSite.progress", { step: place, total: FIRST_SITE_STEPS })}
            className="flex w-[5.5rem] gap-f3"
          >
            {Array.from({ length: FIRST_SITE_STEPS }, (_, i) => (
              <span
                key={i}
                className={cn(
                  "h-f5 flex-1 rounded-full",
                  step === "done" || i < place - 1
                    ? "bg-primary"
                    : i === place - 1
                      ? "bg-accent"
                      : "bg-surface-3",
                )}
              />
            ))}
          </span>
        </div>
        <p aria-live="polite" className="mt-f3 text-sm text-text-secondary">
          {step === "done"
            ? t("firstSite.done.text", { name: firstSiteOf(snapshot)?.name ?? "" })
            : t(`firstSite.${step}.text`)}
        </p>
        {error?.step === step ? (
          <p role="alert" className="mt-f3 text-sm text-status-danger">
            {error.text}
          </p>
        ) : null}
      </div>
      <div className="flex items-center gap-f8">
        {actions[step]()}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={t("firstSite.close")}
          title={t("firstSite.close")}
          onClick={() => setClosed(true)}
        >
          <X aria-hidden />
        </Button>
      </div>
    </section>
  );
}

function BackToFirstSteps({ label }: { label: string }) {
  const navigate = useNavigate();
  return (
    <Button
      type="button"
      onClick={() => {
        // The list may have been hidden on the home page: this button leads to it.
        useGuidanceStore.getState().setSteps("shown");
        void navigate("/");
      }}
    >
      {label}
      <ArrowRight aria-hidden />
    </Button>
  );
}
