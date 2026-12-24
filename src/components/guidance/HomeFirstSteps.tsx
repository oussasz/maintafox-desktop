/** The first steps on the home page, for who sets up the plant; nothing for everybody else. */
import { HardDriveDownload, Smartphone } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { useModuleCapabilities } from "@/hooks/use-module-capabilities";
import { usePermissions } from "@/hooks/use-permissions";
import { isModuleCapabilityAllowed } from "@/lib/module-capability";
import { useGuidanceStore } from "@/stores/guidance-store";
import { P } from "@shared/rbac/permissions.generated";

import { type FirstStepRow, FirstStepsPanel } from "./FirstStepsPanel";
import { type FirstStepId, firstStepsView, stepToOpen } from "./first-steps";
import { firstStepsOnHome } from "./guidance-rules";
import { STEP_ICONS } from "./step-icons";
import { openFirstStep } from "./step-openers";

const RULES_PATH = "/settings?tab=rules";
/** Useful next, never counted: their screens. */
const NEXT_PATHS: Record<string, string> = {
  phone: "/admin?tab=phones",
  backup: "/settings?tab=backup",
};
/** "Ensuite" shows once this many steps are done: not one more thing to read on the first day. */
const NEXT_FROM = 4;

export function HomeFirstSteps() {
  const { t, ready } = useTranslation("guidance");
  const navigate = useNavigate();
  const { can } = usePermissions();
  const { capabilityMap } = useModuleCapabilities();
  const status = useGuidanceStore((s) => s.status);
  const person = useGuidanceStore((s) => s.person);
  const setSteps = useGuidanceStore((s) => s.setSteps);
  const setAlone = useGuidanceStore((s) => s.setAlone);

  const view = firstStepsOnHome(status, person) ? firstStepsView(status, person.alone) : null;
  if (!ready || !view) return null;

  const steps = view.steps.map((step): FirstStepRow => {
    const row: FirstStepRow = {
      id: step.id,
      icon: STEP_ICONS[step.id],
      title: t(`steps.${step.id}.title`),
      reason: t(`steps.${step.id}.reason`),
      state: step.state,
      action: t(`steps.${step.id}.action`),
      doneWith: step.doneWith ?? undefined,
      lockedBy: step.waitsFor ? t(`steps.after.${step.waitsFor}`) : undefined,
    };
    if (step.askAlone) {
      row.aside = { label: t("steps.alone"), onSelect: () => setAlone(true) };
    } else if (step.saidAlone) {
      row.aside = { label: t("steps.notAlone"), onSelect: () => setAlone(false) };
    } else if (
      step.id === "close_order" &&
      step.state === "current" &&
      person.alone &&
      can(P.ADM_SETTINGS)
    ) {
      // Checking one's own work needs a rule that is off by default: the list only shows the way.
      row.aside = { label: t("steps.rules"), onSelect: () => void navigate(RULES_PATH) };
    }
    return row;
  });

  const next = [
    {
      id: "phone",
      icon: Smartphone,
      show: can(P.ADM_USERS) && isModuleCapabilityAllowed(capabilityMap, P.SYNC_VIEW),
    },
    { id: "backup", icon: HardDriveDownload, show: can(P.ADM_SETTINGS) },
  ].filter((item) => item.show);

  return (
    <FirstStepsPanel
      title={t("steps.title")}
      progress={t("steps.progress", { done: view.doneCount, total: view.steps.length })}
      doneCount={view.doneCount}
      steps={steps}
      onOpen={(id) => {
        const path = NEXT_PATHS[id];
        if (path) void navigate(path);
        else {
          openFirstStep(
            stepToOpen(view, id as FirstStepId),
            navigate,
            status?.list?.order_to_close_id ?? null,
          );
        }
      }}
      hideLabel={t("steps.hide")}
      onHide={() => setSteps("hidden")}
      doneLabel={t("steps.done")}
      {...(view.complete
        ? { complete: { text: t("steps.complete.text"), close: t("steps.complete.close") } }
        : {})}
      {...(view.doneCount >= NEXT_FROM && next.length > 0
        ? {
            next: {
              label: t("steps.next.title"),
              items: next.map(({ id, icon }) => ({
                id,
                icon,
                title: t(`steps.next.${id}` as never),
              })),
            },
          }
        : {})}
    />
  );
}
