import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { type MessageCategoryOption, listMessageCategories } from "@/services/messaging-service";

import { categoryText } from "./messaging-format";

const NONE = "__none__";

/**
 * The plant's `MSG.CATEGORY` list. `ReferenceCombobox` cannot be used here: it loads its options
 * itself through the reference-read right, which ordinary messaging users may not hold, and it
 * has no way to be given options. The options come from `listMessageCategories` (msg.use only).
 */
export function CategorySelect({
  value,
  onChange,
  id,
}: {
  value: string | null;
  onChange: (v: string | null) => void;
  id?: string;
}) {
  const { t } = useTranslation("messaging");
  const [options, setOptions] = useState<MessageCategoryOption[]>([]);
  useEffect(() => {
    let cancelled = false;
    listMessageCategories()
      .then((rows) => {
        if (!cancelled) setOptions(rows);
      })
      .catch(() => {
        if (!cancelled) setOptions([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return (
    <Select value={value ?? NONE} onValueChange={(v) => onChange(v === NONE ? null : v)}>
      <SelectTrigger id={id} aria-label={t("compose.category")}>
        <SelectValue placeholder={t("compose.categoryPlaceholder")} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>{t("compose.categoryNone")}</SelectItem>
        {options.map((o) => (
          <SelectItem key={o.code} value={o.code}>
            {categoryText(o)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
