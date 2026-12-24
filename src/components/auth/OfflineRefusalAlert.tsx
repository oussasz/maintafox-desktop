import { useTranslation } from "react-i18next";

import { AuthAlert } from "@/components/auth/shell/AuthPrimitives";
import { offlineRefusalKey } from "@/lib/offline-refusal";

/** Why a sign-in without a network was refused, and what to do. Nothing for another code. */
export function OfflineRefusalAlert({ code, className }: { code: string; className?: string }) {
  const { t } = useTranslation("auth");
  const key = offlineRefusalKey(code);
  if (!key) return null;
  return (
    <AuthAlert
      tone="warning"
      title={t(`login.offline.${key}.title`)}
      {...(className ? { className } : {})}
    >
      <p>{t(`login.offline.${key}.message`)}</p>
    </AuthAlert>
  );
}
