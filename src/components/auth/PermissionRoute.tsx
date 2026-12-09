import type { ReactNode } from "react";
import { Outlet } from "react-router-dom";

import { PageLoader } from "@/components/ui/maintafox-loader";
import { usePermissions } from "@/hooks/use-permissions";
import { type PermissionName } from "@shared/rbac/permissions.generated";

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
 * `<Outlet />` only if the permission check passes.
 *
 * Usage in router.tsx:
 *   <Route element={<PermissionRoute permission={P.EQ_VIEW} />}>
 *     <Route path="equipment" element={<EquipmentPage />} />
 *   </Route>
 */
export function PermissionRoute({ permission, anyOf, allOf, fallback }: PermissionRouteProps) {
  const { can, canAny, canAll, isLoading } = usePermissions();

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

  if (!allowed) {
    return <>{fallback ?? <UnauthorizedPage />}</>;
  }

  return <Outlet />;
}
