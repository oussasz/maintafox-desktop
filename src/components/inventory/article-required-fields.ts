import type { InventoryArticleInputFull } from "@/services/inventory-service";

/** Label keys (inventory) of the required article fields still empty, in the order of the form. */
export function missingArticleFieldKeys(form: InventoryArticleInputFull) {
  return [
    !form.article_code.trim() && ("article.form.code" as const),
    !form.article_name.trim() && ("article.form.name" as const),
    form.unit_value_id <= 0 && ("article.form.unit" as const),
    form.stocking_type_value_id <= 0 && ("detail.fields.stockingType" as const),
    form.tax_category_value_id <= 0 && ("detail.fields.taxCategory" as const),
  ].filter((key) => key !== false);
}
