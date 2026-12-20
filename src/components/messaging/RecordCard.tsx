import { CalendarClock, ClipboardList, Cog, FileText, ShieldCheck, Wrench } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { cn } from "@/lib/utils";
import type { RecordCard as RecordCardData } from "@/services/messaging-service";
import { useMessagingUiStore } from "@/stores/messaging-ui-store";

import { MessageRecordStatus } from "./MessageRecordStatus";

const KIND_ICON: Record<string, LucideIcon> = {
  work_orders: Wrench,
  intervention_requests: ClipboardList,
  equipment: Cog,
  work_permits: ShieldCheck,
  pm_plans: CalendarClock,
  library_documents: FileText,
};

/** The page that opens a record (each page reads its own query parameter). The id is never shown. */
export function recordRoute(
  kind: string,
  id: number,
  extra?: { categoryCode?: string | null | undefined; search?: string | null | undefined },
): string | null {
  switch (kind) {
    case "work_orders":
      return `/work-orders?openWo=${id}`;
    case "intervention_requests":
      return `/requests?openDi=${id}`;
    case "equipment":
      return `/equipment?assetId=${id}`;
    case "work_permits":
      return `/permits?permit=${id}`;
    case "pm_plans":
      return `/pm?planId=${id}`;
    case "library_documents": {
      // The library opens at the document's category with its reference in the search box.
      if (!extra?.categoryCode) return null;
      const q = extra.search ? `?q=${encodeURIComponent(extra.search)}` : "";
      return `/documentation/${encodeURIComponent(extra.categoryCode)}${q}`;
    }
    default:
      return null;
  }
}

interface Props {
  card: RecordCardData;
  /** Set for a picked (not yet sent) record: a remove button sits beside it. */
  onRemove?: () => void;
  className?: string;
}

export function RecordCard({ card, onRemove, className }: Props) {
  const { t } = useTranslation("messaging");
  const navigate = useNavigate();
  const Icon = KIND_ICON[card.record_kind] ?? ClipboardList;
  const route =
    card.available && card.record_id != null
      ? recordRoute(card.record_kind, card.record_id, {
          categoryCode: card.category_code,
          search: card.code,
        })
      : null;

  const body = card.available ? (
    <>
      <span className="flex min-w-0 items-center justify-between gap-f8">
        <span className="truncate font-mono text-sm font-semibold text-text-primary">
          {card.code}
        </span>
        <MessageRecordStatus
          recordKind={card.record_kind}
          statusCode={card.status_code}
          statusLabel={card.status_label}
        />
      </span>
      <span className="block truncate text-sm text-text-secondary">{card.title}</span>
    </>
  ) : (
    <>
      <span className="block text-sm font-semibold text-text-primary">
        {t("record.protected")} · {t("record.unavailable")}
      </span>
      {card.code ? (
        <span className="block truncate font-mono text-xs text-text-muted">{card.code}</span>
      ) : null}
    </>
  );

  const inner = (
    <>
      <span className="flex size-f34 shrink-0 items-center justify-center rounded-full bg-surface-1 text-text-secondary">
        <Icon className="size-f13" aria-hidden />
      </span>
      <span className="min-w-0 flex-1 text-left">{body}</span>
    </>
  );
  const shell = "flex min-w-0 flex-1 items-center gap-f13 rounded-card bg-surface-2 px-f13 py-f8";

  return (
    <div className={cn("flex items-center gap-f5", className)} data-testid="record-card">
      {route ? (
        <button
          type="button"
          title={t("record.open")}
          onClick={() => {
            useMessagingUiStore.getState().setFullScreen(false);
            void navigate(route);
          }}
          className={cn(
            shell,
            "transition-colors hover:bg-surface-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          )}
        >
          {inner}
        </button>
      ) : (
        <div className={shell}>{inner}</div>
      )}
      {onRemove ? (
        <button
          type="button"
          onClick={onRemove}
          aria-label={t("compose.removeLink")}
          className="shrink-0 rounded-control px-f8 py-f5 text-sm text-text-muted hover:text-text-primary"
        >
          ×
        </button>
      ) : null}
    </div>
  );
}
