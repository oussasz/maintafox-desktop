import { useLicenceModules } from "@/hooks/use-licence-modules";
import { P } from "@shared/rbac/permissions.generated";

/**
 * Whether the screens may speak of work permits: the licence includes the module. `context` is the
 * translation context that picks a text's wording without permits (`…_noPermits`) when it does not.
 */
export function usePermitWording(): { permits: boolean; context: "noPermits" | undefined } {
  const permits = useLicenceModules().includes(P.PTW_VIEW);
  return { permits, context: permits ? undefined : "noPermits" };
}
