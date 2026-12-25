/**
 * "Je décide seul": switches on, at every site and with one reason, the five rules that a plant with
 * one maintenance manager needs. It writes the same audited changes as the switches below it and
 * keeps no state of its own: what it shows is read from the rules. It never touches the shared
 * four-eyes rule (permits, reliability decisions, stock counts).
 */
import { CheckCircle2, Circle } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  DECLARER_DECISION_SITE_RULE,
  DEPANNAGE_AUTO_VALIDATION_SITE_RULE,
  MIN_REASON_CHARS,
  PLAN_APPROVAL_SITE_RULE,
  PURCHASE_APPROVAL_SITE_RULE,
  SELF_VERIFICATION_SITE_RULE,
} from "@/components/settings/SiteRulesPanel";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ErrorState } from "@/components/ui/data-state";
import { SettingsPanel } from "@/components/ui/settings-panel";
import { StatusChip } from "@/components/ui/status-chip";
import { Textarea } from "@/components/ui/textarea";
import { usePermissions } from "@/hooks/use-permissions";
import { usePermitWording } from "@/hooks/use-permit-wording";
import { useStepUp } from "@/hooks/use-step-up";
import {
  type SiteSettingView,
  listSiteSettings,
  setSiteSetting,
} from "@/services/settings-service";
import { useAppStore } from "@/store/app-store";
import { P } from "@shared/rbac/permissions.generated";

const RULES = [
  { key: DECLARER_DECISION_SITE_RULE, text: "declarerDecision" },
  { key: SELF_VERIFICATION_SITE_RULE, text: "selfVerification" },
  { key: DEPANNAGE_AUTO_VALIDATION_SITE_RULE, text: "depannageValidation" },
  { key: PLAN_APPROVAL_SITE_RULE, text: "planApproval" },
  { key: PURCHASE_APPROVAL_SITE_RULE, text: "purchaseApproval" },
] as const;

type RuleSites = { rule: (typeof RULES)[number]; sites: SiteSettingView[] };

/** Not switched on itself at this site: a plan rule that only follows the shared one counts as off. */
const isOff = (s: SiteSettingView) => s.value !== true;

export function DecideAlonePanel({
  onToast,
  onChanged,
  reloadKey,
}: {
  onToast: (msg: { title: string; variant?: "default" | "destructive" | "success" }) => void;
  /** Some rules were changed: the panels of the page read theirs again. */
  onChanged: () => void;
  /** Changes when a rule was changed on the page. */
  reloadKey: number;
}) {
  const { t } = useTranslation("settings");
  const { context } = usePermitWording();
  const { withStepUp, StepUpDialogElement } = useStepUp();
  const maySwitchOn = usePermissions().can(P.ADM_ROLES);
  const [rules, setRules] = useState<RuleSites[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [open, setOpen] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [reason, setReason] = useState("");
  // As in `SiteRulesPanel`: a synchronisation is followed, except while the question is open.
  const lastSyncAt = useAppStore((s) => s.syncStatus.lastSyncAt);
  const [shownSync, setShownSync] = useState(lastSyncAt);
  useEffect(() => {
    if (!open) setShownSync(lastSyncAt);
  }, [lastSyncAt, open]);

  const load = useCallback(async () => {
    try {
      const read = await Promise.all(
        RULES.map(async (rule) => ({ rule, sites: await listSiteSettings(rule.key) })),
      );
      setRules(read);
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load, shownSync, reloadKey]);

  if (error != null) {
    return (
      <SettingsPanel title={t("siteRules.decideAlone.title")}>
        <ErrorState error={error} title={t("siteRules.loadError")} onRetry={() => void load()} />
      </SettingsPanel>
    );
  }
  const siteCount = rules?.[0]?.sites.length ?? 0;
  // No site yet: the panels below say what to do first.
  if (rules == null || siteCount === 0) return null;
  const on = rules.filter((r) => !r.sites.some(isOff)).length;
  const allOn = on === rules.length;
  const total = rules.length;

  const switchOn = async () => {
    try {
      for (const { rule, sites } of rules) {
        for (const site of sites.filter(isOff)) {
          await withStepUp(() =>
            setSiteSetting({
              site_node_id: site.site_node_id,
              key: rule.key,
              value: true,
              reason: reason.trim(),
              expected_row_version: site.row_version,
            }),
          );
        }
      }
    } catch (err) {
      // What was written stays on. The question stays open with the rules as
      // they are now, so that a second try writes only what is missing.
      setStopped(true);
      onChanged();
      await load();
      throw err;
    }
    onToast({ title: t("siteRules.decideAlone.saved"), variant: "success" });
    onChanged();
  };

  return (
    <SettingsPanel title={t("siteRules.decideAlone.title")}>
      <div className="flex flex-wrap items-center justify-between gap-f13">
        <div className="min-w-0 flex-1 space-y-f3">
          <p className="text-sm text-text-primary">
            {t(allOn ? "siteRules.decideAlone.allOn" : "siteRules.decideAlone.help")}
          </p>
          <p className="text-xs text-text-secondary">
            {t("siteRules.decideAlone.unchanged", { context })}
          </p>
          {!allOn && !maySwitchOn ? (
            <p className="text-xs text-text-secondary">{t("siteRules.decideAlone.adminOnly")}</p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-f8">
          <StatusChip
            tone={on > 0 ? "warning" : "neutral"}
            label={t("siteRules.decideAlone.count", { on, total })}
          />
          {allOn ? null : (
            <Button
              disabled={!maySwitchOn}
              onClick={() => {
                setReason(t("siteRules.decideAlone.defaultReason"));
                setStopped(false);
                setOpen(true);
              }}
            >
              {t("siteRules.decideAlone.button")}
            </Button>
          )}
        </div>
      </div>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={t("siteRules.decideAlone.confirmTitle")}
        description={
          siteCount === 1
            ? t("siteRules.decideAlone.confirmBody")
            : t("siteRules.decideAlone.confirmBodySites", { n: siteCount })
        }
        confirmLabel={t("siteRules.decideAlone.confirm")}
        destructive
        confirmDisabled={reason.trim().length < MIN_REASON_CHARS}
        onConfirm={switchOn}
      >
        <ul className="space-y-f5 text-sm">
          {rules.map(({ rule, sites }) => {
            const off = sites.some(isOff);
            const Icon = off ? Circle : CheckCircle2;
            return (
              <li key={rule.key} className="flex items-start gap-f8">
                <Icon className="mt-f3 size-f13 shrink-0" aria-hidden />
                <span className="min-w-0 flex-1 text-text-primary">
                  {t(`siteRules.decideAlone.rules.${rule.text}`)}
                </span>
                {off ? null : (
                  <span className="text-xs text-text-secondary">{t("siteRules.on")}</span>
                )}
              </li>
            );
          })}
        </ul>
        <p className="rounded-tile border border-surface-border px-f13 py-f8 text-sm text-text-secondary">
          {t("siteRules.decideAlone.unchanged", { context })}
        </p>
        {stopped ? (
          <p role="alert" className="text-sm text-tone-danger-fg">
            {t("siteRules.decideAlone.stopped", { on, total })}
          </p>
        ) : null}
        <label className="grid gap-f5 text-sm">
          <span className="text-text-secondary">{t("siteRules.reason")}</span>
          <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
          <span className="text-xs text-text-muted">
            {t("siteRules.reasonHint", { min: MIN_REASON_CHARS })}
          </span>
        </label>
      </ConfirmDialog>
      {StepUpDialogElement}
    </SettingsPanel>
  );
}
