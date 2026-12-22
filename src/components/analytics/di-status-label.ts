import type { TFunction } from "i18next";

/** Translated label for a DI workflow status code; unknown codes read "Other status". */
export function diStatusLabel(t: TFunction<"reports">, code: string): string {
  return t(`hub.dashboards.diStatus.${code}`, {
    defaultValue: t("hub.dashboards.diStatus.other"),
  });
}
