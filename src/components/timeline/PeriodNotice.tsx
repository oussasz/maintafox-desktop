import { useTranslation } from "react-i18next";

import type { PeriodFault } from "@/components/timeline/use-timeline-period";

/** Says why the two date fields above are not followed. */
export function PeriodNotice({ fault }: { fault: PeriodFault | null }) {
  const { t } = useTranslation("common");
  if (!fault) return null;
  return (
    <p role="alert" className="text-xs text-tone-danger-fg">
      {t(`resourceTimeline.period.${fault}`)}
    </p>
  );
}
