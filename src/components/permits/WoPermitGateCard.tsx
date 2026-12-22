import { HardHat } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { Button } from "@/components/ui";
import { StatusChip } from "@/components/ui/status-chip";
import { PERMIT_STATUS_TONE, toneOf } from "@/design-system/tone";
import { useAccessAt } from "@/hooks/use-access-at";
import { describeAppError } from "@/lib/app-error";
import {
  TERMINAL_PERMIT_STATUSES,
  type WorkPermitRecord,
  listPermitsForWorkOrder,
} from "@/services/permit-service";
import { getWo } from "@/services/wo-service";
import type { RequiredPermitView } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

import { PERMIT_QUERY_CREATE_FOR_WO, PERMIT_QUERY_SELECT } from "./permit-rules";
import { usePermitTypeName } from "./permit-type-name";

function gateTone(stop: boolean, ready: boolean): string {
  if (stop) return "border-tone-danger-border bg-tone-danger-bg";
  return ready
    ? "border-tone-success-border bg-tone-success-bg"
    : "border-tone-warning-border bg-tone-warning-bg";
}

/** Order of the listed permits: stopping ones, then those not active yet, then the active ones. */
function listRank(p: WorkPermitRecord): number {
  if (p.status === "suspended" || p.status === "revalidation_required") return 0;
  return p.status === "active" ? 2 : 1;
}

/**
 * The stop sentence an ended permit calls for, or null: it expired, or it was cancelled while it
 * covered work (activated, not handed back). A draft cancelled before activation, or a permit
 * cancelled after its hand-back, covered nothing. With the work under way, any cancelled permit
 * stops it: one cancelled on another PC can arrive without those times.
 */
function endedStopKey(p: WorkPermitRecord | undefined, underWay: boolean) {
  if (p?.status === "expired") return "woGate.stopExpired";
  return p?.status === "cancelled" &&
    (underWay || (p.activated_at != null && p.handed_back_at == null))
    ? "woGate.stopCancelled"
    : null;
}

/**
 * Order statuses with the work started and not finished. On hold counts: work running here is put
 * on hold by itself when its permit ends on another PC (`permit/ended_hold.rs`).
 */
const WORK_UNDER_WAY: ReadonlySet<string> = new Set(["in_progress", "on_hold"]);

interface WoPermitGateCardProps {
  workOrderId: number;
  /** The work order's site (`entity_id`); rights are read there. None: plant-wide rights only. */
  workOrderSiteId?: number | null | undefined;
  /** Bump to refetch (e.g. after the WO row version changes). */
  refreshKey?: number | string;
}

/**
 * Shown on a WO that `requires_permit`: tells the user whether the PTW gate
 * (`permit/wo_gate.rs`) will let the WO start, and links to create / open the permit. Several live
 * permits linked to the work order are each listed, those not active yet first, after the required
 * types that have no live permit. The required types are read with the work order each time: a saved
 * record held by the screen comes without them.
 */
export function WoPermitGateCard({
  workOrderId,
  workOrderSiteId,
  refreshKey,
}: WoPermitGateCardProps) {
  const { t } = useTranslation("permits");
  const { t: tOt } = useTranslation("ot");
  // The permit rights count at the work order's site (node 0 = plant-wide rights only).
  const { can, loading: accessLoading } = useAccessAt(
    workOrderSiteId != null && workOrderSiteId > 0 ? workOrderSiteId : 0,
  );
  const navigate = useNavigate();
  const typeName = usePermitTypeName();
  const [permits, setPermits] = useState<WorkPermitRecord[]>([]);
  const [requiredPermits, setRequiredPermits] = useState<RequiredPermitView[]>([]);
  const [underWay, setUnderWay] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoaded(false);
    setLoadError(null);
    Promise.all([
      listPermitsForWorkOrder(workOrderId),
      getWo(workOrderId, { notifyOnError: false }),
    ])
      .then(([rows, { wo }]) => {
        if (cancelled) return;
        setPermits(rows);
        setRequiredPermits(wo.required_permits ?? []);
        setUnderWay(WORK_UNDER_WAY.has(wo.status_code ?? ""));
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setPermits([]);
          setRequiredPermits([]);
          setLoadError(describeAppError(err).title);
        }
      })
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [workOrderId, refreshKey, reload]);

  if (accessLoading || !can(P.PTW_VIEW) || !loaded) return null;

  if (loadError) {
    return (
      <section
        aria-label={t("woGate.title")}
        data-testid="wo-permit-gate"
        role="alert"
        className="flex flex-wrap items-center gap-3 rounded-tile border border-tone-danger-border bg-tone-danger-bg px-3 py-2 text-sm"
      >
        <HardHat className="h-4 w-4 shrink-0 text-tone-danger-fg" aria-hidden />
        <p className="min-w-0 flex-1 text-text-primary">
          {t("woGate.loadError", { message: loadError })}
        </p>
        <Button size="sm" variant="outline" onClick={() => setReload((n) => n + 1)}>
          {t("actions.retry")}
        </Button>
      </section>
    );
  }

  const livePermits = permits.filter((p) => !TERMINAL_PERMIT_STATUSES.has(p.status));
  // Types the plant's rules require with no live permit (a lifted type is "cleared", not missing):
  // the start is refused for them (`permit/wo_gate.rs`).
  const missing = requiredPermits.filter((r) => r.state === "missing");
  // Required types the work order reads as covered by a permit that is not active, when the list
  // does not show that permit: one outside the reader's sites, or changed between the two reads.
  const unlisted = requiredPermits.filter(
    (r) =>
      r.state === "live" &&
      r.live_permit_status !== "active" &&
      !livePermits.some(
        (p) => p.permit_type_code === r.permit_type_code && p.status === r.live_permit_status,
      ),
  );
  if (livePermits.length > 1 || missing.length > 0 || unlisted.length > 0) {
    const ordered = [...livePermits].sort((a, b) => listRank(a) - listRank(b) || a.id - b.id);
    // The newest ended permit of each missing type: one that expired or was cancelled leaves the
    // work uncovered. `permits` lists the ended ones newest first.
    const ended = missing.map((r) =>
      endedStopKey(
        permits.find(
          (p) =>
            p.permit_type_code === r.permit_type_code && TERMINAL_PERMIT_STATUSES.has(p.status),
        ),
        underWay,
      ),
    );
    if (ordered.length === 0) ended.push(endedStopKey(permits[0], underWay));
    const statuses = [
      ...ordered.map((p) => p.status),
      ...unlisted.map((r) => r.live_permit_status),
    ];
    // A suspended permit, or one to revalidate, stops the work whatever the others say.
    const stopKey = statuses.includes("suspended")
      ? "woGate.stopSuspended"
      : statuses.includes("revalidation_required")
        ? "woGate.stopRevalidation"
        : ended.includes("woGate.stopExpired")
          ? "woGate.stopExpired"
          : ended.includes("woGate.stopCancelled")
            ? "woGate.stopCancelled"
            : null;
    const ready = missing.length === 0 && statuses.every((status) => status === "active");
    const several = ordered.length + missing.length + unlisted.length > 1;
    const sentence = ready
      ? "woGate.readyMany"
      : several
        ? "woGate.requiredMany"
        : "woGate.required";
    return (
      <section
        aria-label={t("woGate.title")}
        data-testid="wo-permit-gate"
        role={stopKey ? "alert" : undefined}
        className={`flex items-start gap-3 rounded-tile border px-3 py-2 text-sm ${gateTone(stopKey != null, ready)}`}
      >
        <HardHat
          className={`mt-0.5 h-4 w-4 shrink-0 ${stopKey ? "text-tone-danger-fg" : "text-text-muted"}`}
          aria-hidden
        />
        <div className="min-w-0 flex-1 space-y-2">
          <p className="font-medium text-text-primary">{t(stopKey ?? sentence)}</p>
          <ul className="space-y-1">
            {missing.map((r) => (
              <li
                key={r.permit_type_code}
                className="flex flex-wrap items-center gap-2 text-xs text-text-muted"
              >
                <span className="font-medium text-text-primary">
                  {typeName(r.permit_type_code, r.permit_type_name)}
                </span>
                <span className="font-medium text-tone-danger-fg">
                  {tOt("permitRule.listMissing")}
                </span>
              </li>
            ))}
            {unlisted.map((r) => (
              <li
                key={r.permit_type_code}
                className="flex flex-wrap items-center gap-2 text-xs text-text-muted"
              >
                <span className="font-medium text-text-primary">
                  {typeName(r.permit_type_code, r.permit_type_name)}
                </span>
                <StatusChip
                  label={t(`status.${r.live_permit_status}`, { defaultValue: t("status.unknown") })}
                  tone={toneOf(PERMIT_STATUS_TONE, r.live_permit_status ?? "")}
                  flow="permit"
                  code={r.live_permit_status ?? ""}
                />
              </li>
            ))}
            {ordered.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-2">
                <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-xs text-text-muted">
                  <span>{t("woGate.linked", { code: p.code })}</span>
                  <span className="font-medium text-text-primary">
                    {typeName(p.permit_type_code, p.permit_type_name ?? p.permit_type_code)}
                  </span>
                  <StatusChip
                    label={t(`status.${p.status}`, { defaultValue: t("status.unknown") })}
                    tone={toneOf(PERMIT_STATUS_TONE, p.status)}
                    flow="permit"
                    code={p.status}
                  />
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={`${t("woGate.open")} ${p.code}`}
                  onClick={() => navigate(`/permits?${PERMIT_QUERY_SELECT}=${p.id}`)}
                >
                  {t("woGate.open")}
                </Button>
              </li>
            ))}
          </ul>
          {missing.length > 0 && can(P.PTW_ISSUE) ? (
            <Button
              size="sm"
              onClick={() => navigate(`/permits?${PERMIT_QUERY_CREATE_FOR_WO}=${workOrderId}`)}
            >
              {t("woGate.create")}
            </Button>
          ) : null}
        </div>
      </section>
    );
  }

  const permit = permits[0] ?? null;
  const live = livePermits[0] ?? null;
  const ready = live?.status === "active";
  // A permit that no longer covers the work (suspended, revalidation required, expired, or
  // cancelled as `endedStopKey` judges it) means the work must stop: danger tone, and the sentence
  // says so — never the amber "required".
  const stopKey =
    permit?.status === "suspended"
      ? "woGate.stopSuspended"
      : permit?.status === "revalidation_required"
        ? "woGate.stopRevalidation"
        : endedStopKey(permit ?? undefined, underWay);
  const stop = stopKey != null && permit != null ? permit : null;
  const shown = stop ?? live;

  return (
    <section
      aria-label={t("woGate.title")}
      data-testid="wo-permit-gate"
      role={stop ? "alert" : undefined}
      className={`flex flex-wrap items-center gap-3 rounded-tile border px-3 py-2 text-sm ${gateTone(stop != null, ready)}`}
    >
      <HardHat
        className={`h-4 w-4 shrink-0 ${stop ? "text-tone-danger-fg" : "text-text-muted"}`}
        aria-hidden
      />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-text-primary">
          {stopKey != null ? t(stopKey) : ready ? t("woGate.ready") : t("woGate.required")}
        </p>
        <p className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
          {shown ? (
            <>
              <span>{t("woGate.linked", { code: shown.code })}</span>
              <StatusChip
                label={t(`status.${shown.status}`, { defaultValue: t("status.unknown") })}
                tone={toneOf(PERMIT_STATUS_TONE, shown.status)}
                flow="permit"
                code={shown.status}
              />
            </>
          ) : (
            t("woGate.none")
          )}
        </p>
      </div>
      {shown ? (
        <Button
          size="sm"
          variant="outline"
          onClick={() => navigate(`/permits?${PERMIT_QUERY_SELECT}=${shown.id}`)}
        >
          {t("woGate.open")}
        </Button>
      ) : null}
      {/* No live permit (none yet, or the last one expired / was cancelled): a new one can be asked. */}
      {!live && can(P.PTW_ISSUE) ? (
        <Button
          size="sm"
          onClick={() => navigate(`/permits?${PERMIT_QUERY_CREATE_FOR_WO}=${workOrderId}`)}
        >
          {t("woGate.create")}
        </Button>
      ) : null}
    </section>
  );
}
