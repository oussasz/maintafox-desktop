/**
 * `/reliability`: the first list of the reliability menu ("Équipements pénalisants"), with the period,
 * site and class of the address. An equipment handed over (asset record, work order) goes to the
 * guided new study instead.
 */
import { Navigate, useSearchParams } from "react-router-dom";

import { KeepQueryRedirect, RAMS_PATH } from "@/components/reliability/rams-nav";

export function RamsHomePage() {
  const [params] = useSearchParams();
  const handed = params.get("equipment");
  if (handed) {
    return (
      <Navigate to={`${RAMS_PATH.newStudy}?equipment=${encodeURIComponent(handed)}`} replace />
    );
  }
  return <KeepQueryRedirect to={RAMS_PATH.badActors} />;
}
