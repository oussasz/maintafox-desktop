import { AlertTriangle } from "lucide-react";

import { useMobileT } from "../../i18n";
import { Banner } from "../../ui/kit";

/**
 * The engine's reasons for not doing what was asked, announced at once. `partial`: the main action
 * went through and what followed did not.
 */
export function RefusalBanner({
  lines,
  partial = false,
}: {
  lines: string[] | null;
  partial?: boolean;
}) {
  const { t } = useMobileT();
  if (!lines || lines.length === 0) return null;
  return (
    <Banner
      tone={partial ? "warning" : "danger"}
      alert
      icon={<AlertTriangle size={22} aria-hidden />}
      title={t(partial ? "exec.partial" : "exec.refused")}
    >
      {lines.map((line) => (
        <p key={line} className="mf-banner__line">
          {line}
        </p>
      ))}
    </Banner>
  );
}
