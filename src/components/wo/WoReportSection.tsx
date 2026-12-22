/** The report written at mechanical completion (`work_orders.conclusion`), on the PC order. */

import { useTranslation } from "react-i18next";

export function WoReportSection({ report }: { report: string | null | undefined }) {
  const { t } = useTranslation("ot");
  if (!report?.trim()) return null;
  return (
    <section aria-labelledby="wo-detail-report" className="space-y-1">
      <h3 id="wo-detail-report" className="text-xs font-semibold text-text-muted">
        {t("completion.report")}
      </h3>
      <p className="whitespace-pre-wrap break-words text-sm text-text-primary">{report}</p>
    </section>
  );
}
