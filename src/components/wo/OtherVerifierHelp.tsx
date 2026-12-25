/**
 * What to do under a refusal that no rule lifts (a permit or safety order is always verified by
 * another person): that person's account, their first sign-in, and the return to close. It explains
 * the rule and changes nothing in it. The way to the accounts is offered only to someone who may
 * create one (`create_user`: adm.users, plant-wide).
 */
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { Button } from "@/components/ui/button";
import { usePlantWideAccess } from "@/components/wo/WoSiteScope";
import { P } from "@shared/rbac/permissions.generated";

const USERS_PATH = "/admin?tab=users";

export function OtherVerifierHelp() {
  const { t } = useTranslation("ot");
  const { can } = usePlantWideAccess();
  const mayCreate = can(P.ADM_USERS);
  return (
    <div
      className="space-y-2 rounded-tile border border-surface-border p-3 text-sm text-text-primary"
      data-testid="wo-other-verifier-help"
    >
      <p className="font-medium">{t("closeout.otherVerifier.title")}</p>
      <ol className="list-decimal space-y-1 pl-5">
        <li>
          {t(
            mayCreate
              ? "closeout.otherVerifier.accountCreate"
              : "closeout.otherVerifier.accountAsk",
          )}
        </li>
        <li>{t("closeout.otherVerifier.signIn")}</li>
        <li>{t("closeout.otherVerifier.close")}</li>
      </ol>
      {mayCreate ? <OpenUsersButton /> : null}
    </div>
  );
}

function OpenUsersButton() {
  const { t } = useTranslation("ot");
  const navigate = useNavigate();
  return (
    <Button type="button" size="sm" variant="outline" onClick={() => navigate(USERS_PATH)}>
      {t("closeout.otherVerifier.openUsers")}
    </Button>
  );
}
