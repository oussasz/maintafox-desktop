/**
 * One rule of Settings › Règles de travail (`WorkingRulesSection`): a planning site may relax it for
 * itself, or every site at once.
 * Changed under step-up with a reason; every change is listed with who, when, old → new and why. A
 * site without a rule keeps the strict default.
 */
import { History, ShieldAlert } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SettingsPanel } from "@/components/ui/settings-panel";
import { StatusChip } from "@/components/ui/status-chip";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useFormatters } from "@/hooks/use-formatters";
import { usePermissions } from "@/hooks/use-permissions";
import { usePermitWording } from "@/hooks/use-permit-wording";
import { useStepUp } from "@/hooks/use-step-up";
import { visibleOrgCode } from "@/lib/display";
import {
  type SiteSettingEvent,
  type SiteSettingView,
  listSiteSettingEvents,
  listSiteSettings,
  setSiteSetting,
} from "@/services/settings-service";
import { useAppStore } from "@/store/app-store";
import { P } from "@shared/rbac/permissions.generated";

/**
 * Per-site rule: the proposer of a reliability decision, and the author or submitter of a work
 * permit, may approve it. Plans follow it only where `PLAN_APPROVAL_SITE_RULE` is not set.
 */
export const SELF_APPROVAL_SITE_RULE = "reliability.decisions.allow_self_approval";
/**
 * Per-site rule: dépannages of the site are approved automatically at their close, with no
 * validator (`wo::depannage_validation`, CMMS Advisor decision 2026-11-04).
 */
export const DEPANNAGE_AUTO_VALIDATION_SITE_RULE = "wo.depannage.auto_validation";
/** Per-site rule: requesters may approve and convert their own request (`di::access`). */
export const DECLARER_DECISION_SITE_RULE = "di.allow_declarer_decision";
/** Per-site rule: the person who did the work may verify it (`wo::self_verification`). */
export const SELF_VERIFICATION_SITE_RULE = "wo.allow_self_verification";
/** Per-site rule: the author of a maintenance plan may approve and publish it (`pm::four_eyes`). */
export const PLAN_APPROVAL_SITE_RULE = "pm.allow_self_approval";
/**
 * Per-site rule: the author of a purchase request or order may approve it, once every site has the
 * rule on (`inventory::approvals`): a purchase belongs to no site.
 */
export const PURCHASE_APPROVAL_SITE_RULE = "inventory.allow_purchase_self_approval";
/** Shortest reason accepted (same rule as the server). */
export const MIN_REASON_CHARS = 10;

export function SiteRulesPanel({
  onToast,
  rule = SELF_APPROVAL_SITE_RULE,
  textKey = "selfApproval",
  reloadKey = 0,
  onChanged,
}: {
  onToast: (msg: { title: string; variant?: "default" | "destructive" | "success" }) => void;
  /** The site rule shown (a key of the backend's site settings). */
  rule?: string;
  /** Its texts under `siteRules.<textKey>` (label, help, active, title). */
  textKey?:
    | "selfApproval"
    | "depannageValidation"
    | "declarerDecision"
    | "selfVerification"
    | "planApproval"
    | "purchaseApproval";
  /** Changes when a rule was changed on the page. */
  reloadKey?: number;
  /** This rule was changed here. */
  onChanged?: () => void;
}) {
  const { t } = useTranslation("settings");
  const { context } = usePermitWording();
  const { formatDateTime } = useFormatters();
  const { withStepUp, StepUpDialogElement } = useStepUp();
  // Switching a rule on is an administrator's act (`settings::site::RELAXING_RIGHTS`; the page itself
  // needs the settings right); switching it off is not.
  const maySwitchOn = usePermissions().can(P.ADM_ROLES);
  const [sites, setSites] = useState<SiteSettingView[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [siteId, setSiteId] = useState<number | null>(null);
  const [events, setEvents] = useState<SiteSettingEvent[] | null>(null);
  const [eventsError, setEventsError] = useState<unknown>(null);
  const [pending, setPending] = useState<boolean | null>(null);
  const [reason, setReason] = useState("");
  const [allSites, setAllSites] = useState(false);
  // A synchronisation can change what is shown: the server may refuse a rule switched on here.
  // Held while a change waits for its confirmation: it is sent with the version the person saw, so a
  // change made elsewhere meanwhile is still refused as stale.
  const lastSyncAt = useAppStore((s) => s.syncStatus.lastSyncAt);
  const [shownSync, setShownSync] = useState(lastSyncAt);
  useEffect(() => {
    if (pending == null) setShownSync(lastSyncAt);
  }, [lastSyncAt, pending]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const read = await listSiteSettings(rule);
      setSites(read);
      // A plant with one site has nothing to choose.
      if (read.length === 1) setSiteId(read[0]?.site_node_id ?? null);
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, [rule]);

  const loadEvents = useCallback(
    async (site: number) => {
      setEventsError(null);
      try {
        setEvents(await listSiteSettingEvents(site, rule));
      } catch (e) {
        setEvents(null);
        setEventsError(e);
      }
    },
    [rule],
  );

  useEffect(() => {
    void load();
  }, [load, shownSync, reloadKey]);

  useEffect(() => {
    if (siteId != null) void loadEvents(siteId);
  }, [siteId, loadEvents, shownSync, reloadKey]);

  const site = useMemo(
    () => sites?.find((s) => s.site_node_id === siteId) ?? null,
    [sites, siteId],
  );
  const effective = site ? (site.value ?? site.default_value) : false;
  // The purchase rule counts only once every site has it on.
  const sitesOn = sites?.filter((s) => s.value === true).length ?? 0;
  const sitesTotal = sites?.length ?? 0;
  const waitsForSites = rule === PURCHASE_APPROVAL_SITE_RULE && sitesOn < sitesTotal;
  const onOff = (v: boolean) => (v ? t("siteRules.on") : t("siteRules.off"));

  return (
    <SettingsPanel
      title={textKey === "selfApproval" ? t("siteRules.title") : t(`siteRules.${textKey}.title`)}
    >
      {error != null ? (
        <ErrorState
          error={error}
          title={t("siteRules.loadError")}
          onRetry={() => void load()}
          retrying={loading}
        />
      ) : sites == null ? (
        <LoadingState />
      ) : sites.length === 0 ? (
        <EmptyState title={t("siteRules.noSites")} description={t("siteRules.noSitesHint")} />
      ) : (
        <>
          <label className="grid gap-f5 text-sm sm:max-w-sm">
            <span className="font-medium text-text-primary">{t("siteRules.site")}</span>
            <Select
              value={siteId != null ? String(siteId) : ""}
              onValueChange={(v) => setSiteId(Number(v))}
            >
              <SelectTrigger aria-label={t("siteRules.site")}>
                <SelectValue placeholder={t("siteRules.pickSite")} />
              </SelectTrigger>
              <SelectContent>
                {sites.map((s) => (
                  <SelectItem key={s.site_node_id} value={String(s.site_node_id)}>
                    {[visibleOrgCode(s.site_code), s.site_name].filter(Boolean).join(" · ")}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
          {site ? (
            <div className="space-y-f8 rounded-tile border border-surface-border p-f13">
              <div className="flex flex-wrap items-start justify-between gap-f13">
                <div className="min-w-0 flex-1 space-y-f3">
                  <label
                    htmlFor={`site-rule-${textKey}`}
                    className="text-sm font-medium text-text-primary"
                  >
                    {t(`siteRules.${textKey}.label`, { context })}
                  </label>
                  <p className="text-xs text-text-secondary">
                    {t(`siteRules.${textKey}.help`, { context })}
                  </p>
                  <p className="flex flex-wrap items-center gap-f8 text-xs text-text-secondary">
                    {site.value_unreadable ? (
                      <StatusChip
                        tone="danger"
                        label={t("siteRules.unreadable", { value: onOff(site.default_value) })}
                      />
                    ) : site.value == null ? (
                      <span>
                        {t(
                          // On without being set: the plans follow the shared rule.
                          rule === PLAN_APPROVAL_SITE_RULE && site.default_value
                            ? "siteRules.planApproval.notSet"
                            : "siteRules.notSet",
                          { value: onOff(site.default_value) },
                        )}
                      </span>
                    ) : (
                      <span>
                        {t("siteRules.lastChange", {
                          who: site.updated_by_name ?? t("siteRules.unknownUser"),
                          when: site.updated_at ? formatDateTime(site.updated_at) : "",
                        })}
                      </span>
                    )}
                    {effective ? (
                      <StatusChip
                        tone="warning"
                        icon={ShieldAlert}
                        label={
                          waitsForSites
                            ? t("siteRules.purchaseApproval.waitsForSites", {
                                on: sitesOn,
                                total: sitesTotal,
                              })
                            : t(`siteRules.${textKey}.active`)
                        }
                      />
                    ) : null}
                    {site.self_decisions_this_month != null ? (
                      <span>{t("siteRules.thisMonth", { n: site.self_decisions_this_month })}</span>
                    ) : null}
                    {site.refused_value != null ? (
                      <StatusChip
                        tone="danger"
                        label={t(
                          site.refused_value ? "siteRules.refusedOn" : "siteRules.refusedOff",
                        )}
                      />
                    ) : null}
                    {!effective && !maySwitchOn ? <span>{t("siteRules.adminOnly")}</span> : null}
                  </p>
                </div>
                <div className="flex items-center gap-f8">
                  <Switch
                    id={`site-rule-${textKey}`}
                    checked={effective}
                    disabled={!effective && !maySwitchOn}
                    onCheckedChange={(checked) => {
                      setReason("");
                      setAllSites(false);
                      setPending(checked);
                    }}
                  />
                  <span className="text-sm text-text-secondary">{onOff(effective)}</span>
                </div>
              </div>
              <div className="space-y-f5">
                <p className="flex items-center gap-f5 text-xs font-medium text-text-secondary">
                  <History className="size-f13" aria-hidden />
                  {t("siteRules.history")}
                </p>
                {eventsError != null ? (
                  <ErrorState
                    error={eventsError}
                    title={t("siteRules.historyError")}
                    onRetry={() => void loadEvents(site.site_node_id)}
                    className="px-f13 py-f13"
                  />
                ) : events == null ? (
                  <p className="text-xs text-text-secondary">{t("page.loading")}</p>
                ) : events.length === 0 ? (
                  <p className="text-xs text-text-secondary">{t("siteRules.noHistory")}</p>
                ) : (
                  <ul className="space-y-f5 border-l-2 border-surface-border pl-f13 text-xs">
                    {events.map((e) => (
                      <li key={e.id} className="text-text-secondary">
                        <span className="text-text-primary">{formatDateTime(e.changed_at)}</span>
                        {" · "}
                        {e.changed_by_name ?? t("siteRules.unknownUser")}
                        {" · "}
                        {e.old_value == null ? t("siteRules.unset") : onOff(e.old_value)} →{" "}
                        {onOff(e.new_value)}
                        {" · "}
                        {e.reason}
                        {e.refused ? ` · ${t("siteRules.refusedChange")}` : null}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          ) : null}
        </>
      )}
      <ConfirmDialog
        open={pending != null && site != null}
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
        title={t("siteRules.confirmTitle", { site: site?.site_name ?? "" })}
        description={t(
          textKey === "selfApproval"
            ? pending
              ? "siteRules.confirmOnBody"
              : "siteRules.confirmOffBody"
            : `siteRules.${textKey}.${pending ? "confirmOnBody" : "confirmOffBody"}`,
          { site: site?.site_name ?? "", context },
        )}
        confirmLabel={t("siteRules.confirm")}
        destructive={pending === true}
        confirmDisabled={reason.trim().length < MIN_REASON_CHARS}
        onConfirm={async () => {
          if (pending == null || site == null || sites == null) return;
          const changed = allSites
            ? sites.filter((s) => s.value !== pending || s.value_unreadable)
            : [site];
          try {
            for (const s of changed) {
              await withStepUp(() =>
                setSiteSetting({
                  site_node_id: s.site_node_id,
                  key: rule,
                  value: pending,
                  reason: reason.trim(),
                  expected_row_version: s.row_version,
                }),
              );
            }
          } catch (err) {
            // The rule may have changed meanwhile (SITE_SETTING_STALE asks to reload): read the
            // sites and the history again so a retry is sent with the current version. The
            // dialog stays open and the global toast reports the refusal.
            await load();
            await loadEvents(site.site_node_id);
            // Some sites may be changed already ("every site"): the page shows them.
            onChanged?.();
            throw err;
          }
          onToast({ title: t("siteRules.saved"), variant: "success" });
          await load();
          await loadEvents(site.site_node_id);
          onChanged?.();
        }}
      >
        <label className="grid gap-f5 text-sm">
          <span className="text-text-secondary">{t("siteRules.reason")}</span>
          <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
          <span className="text-xs text-text-muted">
            {t("siteRules.reasonHint", { min: MIN_REASON_CHARS })}
          </span>
        </label>
        {sites != null && sites.length > 1 ? (
          <label className="mt-f8 flex items-center gap-f8 text-sm text-text-primary">
            <input
              type="checkbox"
              checked={allSites}
              onChange={(e) => setAllSites(e.target.checked)}
            />
            {t("siteRules.allSites", { n: sites.length })}
          </label>
        ) : null}
      </ConfirmDialog>
      {StepUpDialogElement}
    </SettingsPanel>
  );
}
