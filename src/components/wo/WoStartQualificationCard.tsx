/**
 * Before a work order starts, resumes or is reopened to in progress: the assignee and the crew members the start would refuse
 * for a missing or expired qualification (`qualification::gate::people_starting_work_order`), with
 * the supervisor's override. Shown only when there is something to say, to those the engine answers:
 * `ot.view` and `trn.certify` plant-wide, with the training module in the licence. Nobody else asks.
 */
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  AccountQualificationNotice,
  QualificationCheckNotice,
} from "@/components/personnel/qualification/QualificationCheckNotice";
import { usePlantWideAccess } from "@/components/wo/WoSiteScope";
import { useModuleLicensed } from "@/hooks/use-module-capabilities";
import { describeAppError } from "@/lib/app-error";
import {
  type WoStartQualifications,
  getWoStartQualifications,
} from "@/services/qualification-gate-service";
import { P } from "@shared/rbac/permissions.generated";

interface WoStartQualificationCardProps {
  workOrderId: number;
  /** Bump to refetch (e.g. after the work order's row version changes). */
  refreshKey?: number | string;
}

export function WoStartQualificationCard({
  workOrderId,
  refreshKey,
}: WoStartQualificationCardProps) {
  const { t } = useTranslation("training");
  const access = usePlantWideAccess();
  const training = useModuleLicensed(P.TRN_VIEW);
  const shown =
    access.can(P.OT_VIEW) && access.can(P.TRN_CERTIFY) && training.licensed && !training.loading;
  const [state, setState] = useState<WoStartQualifications | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const refetch = useCallback(() => setReload((n) => n + 1), []);

  useEffect(() => {
    if (!shown) return;
    let cancelled = false;
    getWoStartQualifications(workOrderId)
      .then((next) => {
        if (cancelled) return;
        setState(next);
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setState(null);
        setError(describeAppError(err).title);
      });
    return () => {
      cancelled = true;
    };
  }, [shown, workOrderId, refreshKey, reload]);

  if (!shown) return null;
  if (error) {
    return (
      <p role="alert" className="text-sm text-tone-danger-fg">
        {t("check.startLoadFailed", { reason: error })}
      </p>
    );
  }
  const people = (state?.people ?? []).filter((p) => !p.qualified || p.override_info != null);
  const accounts = state?.unidentified ?? [];
  if (state?.work_order_id !== workOrderId || people.length + accounts.length === 0) return null;

  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold">{t("check.startTitle")}</h3>
      {people.map((check) => (
        <QualificationCheckNotice
          key={check.personnel_id}
          check={check}
          overrideContext={{ context_kind: "work_order", work_order_id: workOrderId }}
          onOverridden={refetch}
        />
      ))}
      {accounts.map((account) => (
        <AccountQualificationNotice
          key={account.user_id}
          userId={account.user_id}
          name={account.name}
          workOrderId={workOrderId}
          onOverridden={refetch}
        />
      ))}
    </section>
  );
}
