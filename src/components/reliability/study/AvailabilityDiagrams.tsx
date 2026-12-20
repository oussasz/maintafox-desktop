/** The label of a generated Markov state ("2 en marche · 0 en panne"). */
import { useTranslation } from "react-i18next";

import { failedCount } from "./availability-defaults";

/** Label of a state: "2 en marche · 0 en panne" for a generated state, the typed label otherwise. */
export function useStateLabel(units: number | null) {
  const { t } = useTranslation("reliability");
  return (id: string, label: string) => {
    const j = failedCount(id);
    return j == null || units == null
      ? label
      : t("rams.availability.markov.stateLabel", { working: units - j, failed: j });
  };
}
