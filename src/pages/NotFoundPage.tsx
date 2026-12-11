/**
 * Fallback screens for navigation:
 *  - NotFoundPage: any address with no screen (catch-all route inside the shell).
 *  - RouteErrorPage: a screen threw while rendering (router `errorElement`).
 * Both keep the user inside Maintafox with a way back, instead of the router's raw error page.
 */
import { AlertTriangle, Compass } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate, useRouteError } from "react-router-dom";

import { PageNotice } from "@/components/layout/PageNotice";
import { Button } from "@/components/ui/button";
import { describeAppError } from "@/lib/app-error";

function HomeButton() {
  const { t } = useTranslation("shell");
  const navigate = useNavigate();
  return <Button onClick={() => void navigate("/")}>{t("notFound.home")}</Button>;
}

export function NotFoundPage() {
  const { t } = useTranslation("shell");
  return (
    <PageNotice
      icon={Compass}
      title={t("notFound.title")}
      body={t("notFound.body")}
      action={<HomeButton />}
    />
  );
}

export function RouteErrorPage() {
  const { t } = useTranslation("shell");
  const error = useRouteError();
  return (
    <PageNotice
      icon={AlertTriangle}
      tone="danger"
      title={t("notFound.errorTitle")}
      body={t("notFound.errorBody")}
      details={error == null ? null : describeAppError(error).title}
      detailsLabel={t("notFound.technicalDetails")}
      action={<HomeButton />}
    />
  );
}
