import type { ReactNode } from "react";
import { Outlet } from "react-router-dom";

import { PageLoader } from "@/components/ui/maintafox-loader";
import { useLicenceModules } from "@/hooks/use-licence-modules";
import { usePermissions } from "@/hooks/use-permissions";
import { type PermissionName } from "@shared/rbac/permissions.generated";

import { ModuleNotIncludedPage } from "../../pages/ModuleNotIncludedPage";
import { UnauthorizedPage } from "../../pages/UnauthorizedPage";

interface PermissionRouteProps {
  /** Single permission check */
  permission?: PermissionName;
  /** Pass if the user has ANY of these permissions */
  anyOf?: PermissionName[];
  /** Pass only if the user has ALL of these permissions */
  allOf?: PermissionName[];
  /** Custom fallback (defaults to UnauthorizedPage) */
  fallback?: ReactNode;
}

/**
 * Route-level permission guard. Wraps a `<Route>` segment and renders
 * `<Outlet />` only if the permission check passes. When it is the licence that leaves the
 * screen's module out, the page says so instead of "access denied": no role would open it.
 *
 * Usage in router.tsx:
 *   <Route element={<PermissionRoute permission={P.EQ_VIEW} />}>
 *     <Route path="equipment" element={<EquipmentPage />} />
 *   </Route>
 */
export function PermissionRoute({ permission, anyOf, allOf, fallback }: PermissionRouteProps) {
  const { can, canAny, canAll, isLoading } = usePermissions();
  const { includes } = useLicenceModules();

  if (isLoading) {
    return <PageLoader />;
  }

  let allowed = false;

  if (permission) {
    allowed = can(permission);
  } else if (anyOf && anyOf.length > 0) {
    allowed = canAny(...anyOf);
  } else if (allOf && allOf.length > 0) {
    allowed = canAll(...allOf);
  } else {
    // No permission constraint specified — allow through
    allowed = true;
  }

  if (!allowed && fallback === undefined) {
    // With "any of" the module is missing only when none of the rights belongs to one included.
    const wanted = permission ? [permission] : (anyOf ?? allOf ?? []);
    const left = wanted.filter((p) => !includes(p));
    const missing = anyOf && !permission && left.length < wanted.length ? undefined : left[0];
    if (missing) return <ModuleNotIncludedPage permission={missing} />;
  }

  if (!allowed) {
    return <>{fallback ?? <UnauthorizedPage />}</>;
  }

  return <Outlet />;
}
