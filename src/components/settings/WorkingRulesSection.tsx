/**
 * Settings › Règles de travail: who may decide alone, site by site (owner decision 2026-12-24, for a
 * plant with one maintenance manager). Every rule is strict until a site relaxes it. The safety rules
 * that no switch lifts are named here, so that nobody looks for them.
 */
import { useTranslation } from "react-i18next";

import {
  DECLARER_DECISION_SITE_RULE,
  DEPANNAGE_AUTO_VALIDATION_SITE_RULE,
  SELF_VERIFICATION_SITE_RULE,
  SiteRulesPanel,
} from "@/components/settings/SiteRulesPanel";

export function WorkingRulesSection({
  onToast,
}: {
  onToast: (msg: { title: string; variant?: "default" | "destructive" | "success" }) => void;
}) {
  const { t } = useTranslation("settings");
  return (
    <section className="space-y-f13">
      <p
        role="note"
        className="rounded-tile border border-tone-warning-border bg-tone-warning-bg px-f13 py-f8 text-sm text-tone-warning-fg"
      >
        {t("siteRules.updateFirst")}
      </p>
      <SiteRulesPanel
        onToast={onToast}
        rule={DECLARER_DECISION_SITE_RULE}
        textKey="declarerDecision"
      />
      <SiteRulesPanel
        onToast={onToast}
        rule={SELF_VERIFICATION_SITE_RULE}
        textKey="selfVerification"
      />
      <SiteRulesPanel
        onToast={onToast}
        rule={DEPANNAGE_AUTO_VALIDATION_SITE_RULE}
        textKey="depannageValidation"
      />
      <SiteRulesPanel onToast={onToast} />
      <p className="text-xs text-text-secondary">{t("siteRules.alwaysTwo")}</p>
    </section>
  );
}
