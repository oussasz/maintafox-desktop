import { useLocaleStore } from "@/stores/locale-store";
import { formatCurrency } from "@/utils/formatters";

/**
 * Money on printed documents, the same on every sheet: the plant currency with the symbol the
 * company chose, or the ISO code of `currency` when the document is priced in another one.
 * Sheets are built outside React, so the locale store is read directly.
 */
export function documentMoney(
  locale: string,
  currency?: string | null,
): (value: number | null | undefined) => string {
  const { activeCurrencyCode, activeCurrencySymbol, activeCurrencyMinorUnits } =
    useLocaleStore.getState();
  // Another currency keeps its own number of decimals (1,255 TND), so quantity × price adds up.
  const foreign = currency && currency !== activeCurrencyCode ? currency : null;
  const foreignDecimals = foreign
    ? new Intl.NumberFormat(locale, { style: "currency", currency: foreign }).resolvedOptions()
        .maximumFractionDigits
    : undefined;
  return (value) => {
    if (value == null) return "—";
    return foreign
      ? formatCurrency(value, locale, foreign, null, foreignDecimals)
      : formatCurrency(
          value,
          locale,
          activeCurrencyCode,
          activeCurrencySymbol,
          activeCurrencyMinorUnits,
        );
  };
}
