/**
 * The way out of a refusal that a rule of Settings › Règles de travail lifts: an administrator opens
 * the page, anyone else is told whom to ask. Never under a refusal that no rule lifts (permits,
 * isolations).
 */
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { Button } from "@/components/ui/button";
import { usePermissions } from "@/hooks/use-permissions";
import { P } from "@shared/rbac/permissions.generated";

const WORKING_RULES_PATH = "/settings?tab=rules";

interface WorkingRulesLinkProps {
  /** Closes the window that shows the refusal, when it would stay over the rules page. */
  onOpen?: () => void;
}

export function WorkingRulesLink({ onOpen }: WorkingRulesLinkProps) {
  const { t } = useTranslation("errors");
  const { can } = usePermissions();
  // The rights that switch a rule on (`settings::site::RELAXING_RIGHTS`).
  if (!can(P.ADM_SETTINGS) || !can(P.ADM_ROLES)) {
    return <p className="text-xs text-text-muted">{t("workingRulesLink.ask")}</p>;
  }
  return <OpenRulesButton {...(onOpen ? { onOpen } : {})} />;
}

function OpenRulesButton({ onOpen }: WorkingRulesLinkProps) {
  const { t } = useTranslation("errors");
  const navigate = useNavigate();
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      onClick={() => {
        onOpen?.();
        navigate(WORKING_RULES_PATH);
      }}
    >
      {t("workingRulesLink.open")}
    </Button>
  );
}
