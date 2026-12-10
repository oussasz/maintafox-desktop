import { User, Users } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Input } from "@/components/ui/input";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { type RecipientOption, searchRecipients } from "@/services/messaging-service";

export function recipientKey(r: Pick<RecipientOption, "kind" | "id">): string {
  return `${r.kind}:${r.id}`;
}

interface Props {
  selected: RecipientOption[];
  onChange: (next: RecipientOption[]) => void;
  /** People already in the conversation (not offered again). */
  exclude?: RecipientOption[];
  /** Only these kinds are offered (all when absent). */
  kinds?: readonly string[];
}

export function RecipientPicker({ selected, onChange, exclude = [], kinds }: Props) {
  const { t } = useTranslation("messaging");
  const [query, setQuery] = useState("");
  const debounced = useDebouncedValue(query, 250);
  const [results, setResults] = useState<RecipientOption[]>([]);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  // A click elsewhere, or focus leaving the picker, closes the suggestions.
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setSearching(true);
    searchRecipients(debounced.trim())
      .then((rows) => {
        if (!cancelled) setResults(rows);
      })
      .catch(() => {
        if (!cancelled) setResults([]);
      })
      .finally(() => {
        if (!cancelled) setSearching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [debounced, open]);

  const taken = new Set([...selected, ...exclude].map(recipientKey));
  const visible = results.filter(
    (r) => !taken.has(recipientKey(r)) && (!kinds || kinds.includes(r.kind)),
  );

  return (
    <div
      ref={root}
      className="relative"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <div className="flex flex-wrap gap-f5 pb-f5">
        {selected.map((r) => (
          <span
            key={recipientKey(r)}
            className="inline-flex max-w-full items-center gap-f5 rounded-chip bg-surface-2 px-f8 py-f3 text-sm"
          >
            {r.kind === "user" ? (
              <User className="size-f13 shrink-0 text-text-muted" aria-hidden />
            ) : (
              <Users className="size-f13 shrink-0 text-text-muted" aria-hidden />
            )}
            <span className="truncate">{r.label}</span>
            {r.detail ? <span className="truncate text-xs text-text-muted">{r.detail}</span> : null}
            <button
              type="button"
              aria-label={t("compose.removeRecipient", { name: r.label })}
              className="text-text-muted hover:text-text-primary"
              onClick={() => onChange(selected.filter((s) => recipientKey(s) !== recipientKey(r)))}
            >
              ×
            </button>
          </span>
        ))}
      </div>
      <Input
        value={query}
        placeholder={t("compose.recipientsPlaceholder")}
        aria-label={t("compose.recipients")}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onClick={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && open) {
            // Closes the suggestions only, not the drawer.
            e.stopPropagation();
            setOpen(false);
          }
        }}
      />
      {open ? (
        <ul
          // Keeps the focus in the field, so the list is not closed by the blur before the click.
          onMouseDown={(e) => e.preventDefault()}
          className="absolute left-0 right-0 z-20 mt-f3 max-h-60 overflow-auto rounded-card border border-surface-border bg-surface-1 py-f3 shadow-panel"
          role="listbox"
        >
          {searching && visible.length === 0 ? (
            <li className="px-f13 py-f8 text-sm text-text-muted">{t("compose.searching")}</li>
          ) : visible.length === 0 ? (
            <li className="px-f13 py-f8 text-sm text-text-muted">{t("compose.noResult")}</li>
          ) : (
            visible.map((r) => (
              <li key={recipientKey(r)} role="option" aria-selected={false}>
                <button
                  type="button"
                  className="flex w-full items-center justify-between gap-f8 px-f13 py-f8 text-start text-sm hover:bg-surface-2"
                  onClick={() => {
                    onChange([...selected, r]);
                    setQuery("");
                    setOpen(false);
                  }}
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{r.label}</span>
                    {r.detail ? (
                      <span className="block truncate text-xs text-text-muted">{r.detail}</span>
                    ) : null}
                  </span>
                  <span className="shrink-0 text-xs text-text-muted">
                    {t(`compose.kind.${r.kind}`, { defaultValue: r.kind })}
                    {r.member_count != null ? (
                      <span className="font-mono"> · {r.member_count}</span>
                    ) : null}
                  </span>
                </button>
              </li>
            ))
          )}
        </ul>
      ) : null}
    </div>
  );
}
