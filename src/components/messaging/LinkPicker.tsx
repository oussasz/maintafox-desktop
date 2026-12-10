import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Input } from "@/components/ui/input";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { type RecordCard as RecordCardData, searchLinkTargets } from "@/services/messaging-service";

import { RecordCard } from "./RecordCard";

export function linkKey(c: RecordCardData): string {
  return `${c.record_kind}:${c.record_id}`;
}

export function LinkPicker({
  selected,
  onChange,
}: {
  selected: RecordCardData[];
  onChange: (next: RecordCardData[]) => void;
}) {
  const { t } = useTranslation("messaging");
  const [query, setQuery] = useState("");
  const debounced = useDebouncedValue(query, 250);
  const [results, setResults] = useState<RecordCardData[]>([]);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    searchLinkTargets(debounced.trim())
      .then((rows) => {
        if (!cancelled) setResults(rows);
      })
      .catch(() => {
        if (!cancelled) setResults([]);
      });
    return () => {
      cancelled = true;
    };
  }, [debounced, open]);

  const taken = new Set(selected.map(linkKey));
  const visible = results.filter(
    (r) => r.available && r.record_id != null && !taken.has(linkKey(r)),
  );

  return (
    <div className="relative space-y-f5">
      {selected.map((c) => (
        <RecordCard
          key={linkKey(c)}
          card={{ ...c }}
          onRemove={() => onChange(selected.filter((s) => linkKey(s) !== linkKey(c)))}
        />
      ))}
      <Input
        value={query}
        placeholder={t("compose.linksPlaceholder")}
        aria-label={t("compose.links")}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && open) {
            // Closes the suggestions only, not the drawer.
            e.stopPropagation();
            setOpen(false);
          }
        }}
      />
      {open ? (
        <ul className="absolute left-0 right-0 z-20 max-h-60 overflow-auto rounded-card border border-surface-border bg-surface-1 py-f3 shadow-panel">
          {visible.length === 0 ? (
            <li className="px-f13 py-f8 text-sm text-text-muted">{t("compose.noResult")}</li>
          ) : (
            visible.map((r) => (
              <li key={linkKey(r)}>
                <button
                  type="button"
                  className="flex w-full flex-col px-f13 py-f8 text-left text-sm hover:bg-surface-2"
                  onClick={() => {
                    onChange([...selected, r]);
                    setQuery("");
                    setOpen(false);
                  }}
                >
                  <span className="flex items-center justify-between gap-f8">
                    <span className="truncate font-mono font-semibold">{r.code}</span>
                    <span className="shrink-0 text-xs text-text-muted">
                      {t(`recordKinds.${r.record_kind}`, { defaultValue: "" })}
                    </span>
                  </span>
                  <span className="truncate text-text-secondary">{r.title}</span>
                </button>
              </li>
            ))
          )}
        </ul>
      ) : null}
    </div>
  );
}
