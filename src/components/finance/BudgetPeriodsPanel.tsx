/**
 * Budget period close (month by month, calendar fiscal year). A closed month refuses new actuals;
 * OT settlements then land in the next open month. A month can only be closed once it has ended
 * and once every OT closed in it is settled. Closing and reopening both change reported figures:
 * they need `fin.approve` and a step-up.
 */
import type { ColumnDef } from "@tanstack/react-table";
import { Lock, LockOpen } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { DataTable } from "@/components/data/DataTable";
import { PERIOD_STATUS_TONE } from "@/components/finance/finance-tone";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { HelpHint } from "@/components/ui/help-hint";
import { Label } from "@/components/ui/label";
import { StatusChip } from "@/components/ui/status-chip";
import { Textarea } from "@/components/ui/textarea";
import { mfEntityForm } from "@/design-system/tokens";
import { mfTone, toneOf } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { usePermissions } from "@/hooks/use-permissions";
import { useStepUp } from "@/hooks/use-step-up";
import {
  type BudgetPeriod,
  closeBudgetPeriod,
  listBudgetPeriods,
  reopenBudgetPeriod,
} from "@/services/finance-cost-service";
import { pushAppToast } from "@/store/app-toast-store";
import { P } from "@shared/rbac/permissions.generated";

export interface BudgetPeriodsPanelProps {
  fiscalYear: number;
  currency: string | null;
  reloadToken?: number;
  onChanged?: () => void;
}

/** Why a month cannot be closed, or null. */
export function closeBlocker(p: BudgetPeriod): "closed" | "future" | "pending" | null {
  if (p.status === "closed") return "closed";
  if (p.is_future) return "future";
  if (p.pending_settlements > 0) return "pending";
  return null;
}

export function BudgetPeriodsPanel({
  fiscalYear,
  currency,
  reloadToken = 0,
  onChanged,
}: BudgetPeriodsPanelProps) {
  const { t } = useTranslation("budget");
  const { formatCurrency, formatDateTime } = useFormatters();
  const { can } = usePermissions();
  const { withStepUp, StepUpDialogElement } = useStepUp();
  const [periods, setPeriods] = useState<BudgetPeriod[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [closing, setClosing] = useState<BudgetPeriod | null>(null);
  const [reopening, setReopening] = useState<BudgetPeriod | null>(null);
  const [text, setText] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setPeriods(await listBudgetPeriods(fiscalYear));
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [fiscalYear]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reloadToken forces a refresh
  useEffect(() => {
    void load();
  }, [load, reloadToken]);

  const monthLabel = useCallback(
    (p: BudgetPeriod) => `${t(`month.${p.calendar_month}`)} ${p.calendar_year}`,
    [t],
  );

  const confirmClose = async () => {
    if (!closing) return;
    const target = closing;
    const updated = await withStepUp(() =>
      closeBudgetPeriod({
        fiscal_year: fiscalYear,
        period_month: target.period_month,
        notes: text.trim() || null,
      }),
    );
    setPeriods(updated);
    pushAppToast({
      title: t("periods.closedToast", { month: monthLabel(target) }),
      variant: "success",
    });
    onChanged?.();
  };

  const confirmReopen = async () => {
    if (!reopening) return;
    const target = reopening;
    const updated = await withStepUp(() =>
      reopenBudgetPeriod({
        fiscal_year: fiscalYear,
        period_month: target.period_month,
        reason: text.trim(),
      }),
    );
    setPeriods(updated);
    pushAppToast({
      title: t("periods.reopenedToast", { month: monthLabel(target) }),
      variant: "success",
    });
    onChanged?.();
  };

  const canApprove = can(P.FIN_APPROVE);
  const columns = useMemo<ColumnDef<BudgetPeriod>[]>(
    () => [
      {
        id: "month",
        header: t("periods.col.month"),
        enableSorting: false,
        cell: ({ row }) => <span className="font-medium">{monthLabel(row.original)}</span>,
      },
      {
        id: "status",
        header: t("periods.col.status"),
        enableSorting: false,
        cell: ({ row }) => (
          <StatusChip
            tone={toneOf(PERIOD_STATUS_TONE, row.original.status)}
            label={t(`periodStatus.${row.original.status}`)}
          />
        ),
      },
      {
        id: "actual",
        header: t("periods.col.actual"),
        accessorFn: (p) => p.actual_amount,
        meta: { className: "text-end" },
        cell: ({ row }) => (
          <span className="font-mono tabular-nums">
            {formatCurrency(row.original.actual_amount, currency ?? undefined)}
          </span>
        ),
      },
      {
        id: "pending",
        header: t("periods.col.pending"),
        accessorFn: (p) => p.pending_settlements,
        meta: { className: "text-end" },
        cell: ({ row }) => (
          <span className="tabular-nums">
            {row.original.pending_settlements > 0 ? row.original.pending_settlements : "—"}
          </span>
        ),
      },
      {
        id: "closedBy",
        header: t("periods.col.closedBy"),
        enableSorting: false,
        meta: { grow: true, growMinClass: "min-w-[13rem]" },
        cell: ({ row }) => {
          const p = row.original;
          const what =
            p.status === "closed" && p.closed_at
              ? t("periods.closedBy", {
                  who: p.closed_by_name ?? "—",
                  at: formatDateTime(p.closed_at),
                })
              : p.reopened_at
                ? t("periods.reopenedAt", { at: formatDateTime(p.reopened_at) })
                : "—";
          const full = p.notes ? `${what} · ${p.notes.replace(/\s+/g, " ")}` : what;
          return (
            <span
              className="line-clamp-3 whitespace-normal break-words text-text-secondary"
              title={full}
            >
              {full}
            </span>
          );
        },
      },
      {
        id: "actions",
        header: () => <span className="sr-only">{t("periods.col.actions")}</span>,
        enableSorting: false,
        enableResizing: false,
        meta: { className: "text-end" },
        cell: ({ row }) => {
          const p = row.original;
          const blocker = closeBlocker(p);
          if (!canApprove) return null;
          if (p.status === "open") {
            return (
              <Button
                size="compact"
                variant="outline"
                disabled={blocker != null}
                title={
                  blocker
                    ? t(`periods.blocker.${blocker}`, { count: p.pending_settlements })
                    : undefined
                }
                onClick={() => {
                  setText("");
                  setClosing(p);
                }}
              >
                <Lock aria-hidden />
                {t("periods.close")}
              </Button>
            );
          }
          if (p.status === "closed") {
            return (
              <Button
                size="compact"
                variant="outline"
                onClick={() => {
                  setText("");
                  setReopening(p);
                }}
              >
                <LockOpen aria-hidden />
                {t("periods.reopen")}
              </Button>
            );
          }
          return null;
        },
      },
    ],
    [t, monthLabel, formatCurrency, formatDateTime, currency, canApprove],
  );

  if (loading && periods.length === 0) return <LoadingState />;
  if (error && periods.length === 0) {
    return <ErrorState error={error} title={t("periods.loadError")} onRetry={() => void load()} />;
  }

  // Months that have ended but are still open: their actuals can still change (field test L7-13).
  const endedOpen = periods.filter((p) => p.status !== "closed" && !p.is_future).length;

  return (
    <div className="space-y-f13">
      <div className="flex items-center gap-f5">
        <h3 className={mfEntityForm.sectionTitle}>{t("periods.caption", { year: fiscalYear })}</h3>
        <HelpHint label={t("periods.caption", { year: fiscalYear })}>
          <p>{t("periods.intro")}</p>
        </HelpHint>
      </div>
      {endedOpen > 0 ? (
        <p
          role="status"
          className={`rounded-tile border px-f13 py-f8 text-sm ${mfTone.attention.panel}`}
        >
          {t("periods.endedOpen", { count: endedOpen })}
        </p>
      ) : null}
      <DataTable
        columns={columns}
        data={periods}
        density="compact"
        paginated={false}
        storageKey="budget-periods"
      />

      <ConfirmDialog
        open={closing != null}
        onOpenChange={(open) => (open ? undefined : setClosing(null))}
        title={closing ? t("periods.closeTitle", { month: monthLabel(closing) }) : ""}
        description={t("periods.closeDescription")}
        confirmLabel={t("periods.close")}
        onConfirm={confirmClose}
      >
        <div className="space-y-1">
          <Label htmlFor="period-notes">{t("periods.notes")}</Label>
          <Textarea
            id="period-notes"
            rows={2}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </div>
      </ConfirmDialog>
      <ConfirmDialog
        open={reopening != null}
        onOpenChange={(open) => (open ? undefined : setReopening(null))}
        title={reopening ? t("periods.reopenTitle", { month: monthLabel(reopening) }) : ""}
        description={t("periods.reopenDescription")}
        confirmLabel={t("periods.reopen")}
        destructive
        confirmDisabled={text.trim().length === 0}
        onConfirm={confirmReopen}
      >
        <div className="space-y-1">
          <Label htmlFor="period-reason">{t("periods.reason")}</Label>
          <Textarea
            id="period-reason"
            rows={2}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </div>
      </ConfirmDialog>
      {StepUpDialogElement}
    </div>
  );
}
