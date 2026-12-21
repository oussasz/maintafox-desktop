import { AlertTriangle } from "lucide-react";

import { useMobileT } from "../../i18n";
import { Banner } from "../../ui/kit";

/** The engine's reasons for not doing what was asked, announced at once. */
export function RefusalBanner({ lines }: { lines: string[] | null }) {
  const { t } = useMobileT();
  if (!lines || lines.length === 0) return null;
  return (
    <Banner
      tone="danger"
      alert
      icon={<AlertTriangle size={22} aria-hidden />}
      title={t("exec.refused")}
    >
      {lines.map((line) => (
        <p key={line} className="mf-banner__line">
          {line}
        </p>
      ))}
    </Banner>
  );
}
