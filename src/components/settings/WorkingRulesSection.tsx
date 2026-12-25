/**
 * Settings › Règles de travail: who may decide alone, site by site (owner decision 2026-12-24, for a
 * plant with one maintenance manager). Every rule is strict until a site relaxes it. The safety rules
 * that no switch lifts are named here, so that nobody looks for them.
 */
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";

import { DecideAlonePanel } from "@/components/settings/DecideAlonePanel";
import {
  DECLARER_DECISION_SITE_RULE,
  DEPANNAGE_AUTO_VALIDATION_SITE_RULE,
  PLAN_APPROVAL_SITE_RULE,
  PURCHASE_APPROVAL_SITE_RULE,
  SELF_VERIFICATION_SITE_RULE,
  SiteRulesPanel,
} from "@/components/settings/SiteRulesPanel";
import { usePermitWording } from "@/hooks/use-permit-wording";

export function WorkingRulesSection({
  onToast,
}: {
  onToast: (msg: { title: string; variant?: "default" | "destructive" | "success" }) => void;
}) {
  const { t } = useTranslation("settings");
  const { context } = usePermitWording();
  // One change is seen by the whole page: the rules and the "Je décide seul" count.
  const [reloadKey, setReloadKey] = useState(0);
  const onChanged = useCallback(() => setReloadKey((k) => k + 1), []);
  const panel = { onToast, reloadKey, onChanged };
  return (
    <section className="space-y-f13">
      <p
        role="note"
        className="rounded-tile border border-tone-warning-border bg-tone-warning-bg px-f13 py-f8 text-sm text-tone-warning-fg"
      >
        {t("siteRules.updateFirst")}
      </p>
      <DecideAlonePanel {...panel} />
      <SiteRulesPanel {...panel} rule={DECLARER_DECISION_SITE_RULE} textKey="declarerDecision" />
      <SiteRulesPanel {...panel} rule={SELF_VERIFICATION_SITE_RULE} textKey="selfVerification" />
      <SiteRulesPanel
        {...panel}
        rule={DEPANNAGE_AUTO_VALIDATION_SITE_RULE}
        textKey="depannageValidation"
      />
      <SiteRulesPanel {...panel} rule={PLAN_APPROVAL_SITE_RULE} textKey="planApproval" />
      <SiteRulesPanel {...panel} rule={PURCHASE_APPROVAL_SITE_RULE} textKey="purchaseApproval" />
      <SiteRulesPanel {...panel} />
      <p className="text-xs text-text-secondary">{t("siteRules.alwaysTwo", { context })}</p>
    </section>
  );
}
