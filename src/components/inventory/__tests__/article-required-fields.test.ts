import { describe, expect, it } from "vitest";

import { missingArticleFieldKeys } from "@/components/inventory/article-required-fields";
import type { InventoryArticleInputFull } from "@/services/inventory-service";

const form = (overrides: Partial<InventoryArticleInputFull>) =>
  ({
    article_code: "ART-1",
    article_name: "Joint",
    unit_value_id: 1,
    stocking_type_value_id: 2,
    tax_category_value_id: 3,
    ...overrides,
  }) as InventoryArticleInputFull;

describe("missingArticleFieldKeys", () => {
  it("names each required field still empty, in the order of the form", () => {
    expect(missingArticleFieldKeys(form({}))).toEqual([]);
    expect(missingArticleFieldKeys(form({ article_code: " ", tax_category_value_id: 0 }))).toEqual([
      "article.form.code",
      "detail.fields.taxCategory",
    ]);
  });
});
