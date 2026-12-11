import { Lock } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import { PageNotice } from "@/components/layout/PageNotice";
import { Button } from "@/components/ui/button";

/**
 * 403 Unauthorized page. Shown by `<PermissionRoute>` when the user
 * lacks the required permissions for a route.
 */
export function UnauthorizedPage() {
  const { t } = useTranslation("auth");

  return (
    <PageNotice
      icon={Lock}
      tone="danger"
      title={t("unauthorized.title")}
      body={t("unauthorized.message")}
      action={
        <Button asChild>
          <Link to="/">{t("unauthorized.backToDashboard")}</Link>
        </Button>
      }
    />
  );
}
