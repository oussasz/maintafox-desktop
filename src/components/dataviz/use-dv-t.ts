// Shared translator for the chart system: every text a chart draws by itself lives in
// `common:dataviz.*` (fr/en). Texts that belong to the data (equipment, units) come from props.
import { useTranslation } from "react-i18next";

export function useDvT() {
  return useTranslation("common").t;
}
