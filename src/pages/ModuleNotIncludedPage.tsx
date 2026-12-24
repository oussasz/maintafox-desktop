import { PackageX } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import { PageNotice } from "@/components/layout/PageNotice";
import { Button } from "@/components/ui/button";
import { moduleCapabilityFromPermission, moduleLabelKey } from "@/lib/module-capability";
import type { PermissionName } from "@shared/rbac/permissions.generated";

/**
 * A screen whose module is not in the licence (`<PermissionRoute>`): not an access refusal, no role
 * would open it. `permission`: a right of that module, to name it.
 */
export function ModuleNotIncludedPage({ permission }: { permission: PermissionName }) {
  const { t } = useTranslation(["errors", "shell", "auth"]);
  const module = moduleCapabilityFromPermission(permission);
  const labelKey = module ? moduleLabelKey(module) : null;

  return (
    <PageNotice
      icon={PackageX}
      title={t("errors:licence.moduleOffTitle")}
      body={t("errors:licence.moduleOff", {
        module: labelKey ? t(`shell:${labelKey}` as never) : t("errors:licence.moduleUnknown"),
      })}
      action={
        <Button asChild>
          <Link to="/">{t("auth:unauthorized.backToDashboard")}</Link>
        </Button>
      }
    />
  );
}
