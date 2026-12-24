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
  return (value) => {
    if (value == null) return "—";
    return currency && currency !== activeCurrencyCode
      ? formatCurrency(value, locale, currency)
      : formatCurrency(
          value,
          locale,
          activeCurrencyCode,
          activeCurrencySymbol,
          activeCurrencyMinorUnits,
        );
  };
}
