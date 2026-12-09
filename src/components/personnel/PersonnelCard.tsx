import { Check, ChevronsUpDown } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ReviewMark } from "@/components/ui/review-mark";
import { cn } from "@/lib/utils";
import type { Personnel } from "@shared/ipc-types";

import { PersonnelPortrait } from "./PersonnelPortrait";
import {
  personnelAvailabilityBadgeClass,
  personnelAvailabilityDotClass,
} from "./personnel-status-styles";
import { usePersonnelLists } from "./use-personnel-lists";

export interface PersonnelCardProps {
  personnel: Personnel;
  onViewDetails: () => void;
}

export function PersonnelCard({ personnel, onViewDetails }: PersonnelCardProps) {
  const { t } = useTranslation("personnel");

  const lists = usePersonnelLists();
  const employmentLabel = lists.text("employment_types", personnel.employment_type);
  const employmentValue = lists.option("employment_types", personnel.employment_type);
  const employmentToReview =
    lists.canRead && !lists.loading && (employmentValue == null || employmentValue.review_required);

  return (
    <Card className="flex flex-col overflow-hidden border-surface-border shadow-sm">
      <CardHeader className="flex flex-row items-start gap-3 space-y-0 pb-2">
        <div className="shrink-0 overflow-hidden rounded-full">
          <PersonnelPortrait
            personnelId={personnel.id}
            photoPath={personnel.photo_path}
            fullName={personnel.full_name}
            sizePx={48}
          />
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold leading-tight">{personnel.full_name}</div>
          <div className="truncate text-xs text-muted-foreground">
            {[personnel.position_name, personnel.entity_name].filter(Boolean).join(" • ") || "—"}
          </div>
        </div>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-3 pt-0">
        <div className="h-px w-full bg-border" />
        <div className="flex items-center gap-2 text-sm">
          <span
            className={cn(
              "inline-block h-2 w-2 shrink-0 rounded-full",
              personnelAvailabilityDotClass(personnel.availability_status),
            )}
            aria-hidden
          />
          <span className="text-muted-foreground">{t("card.statusLabel")}:</span>
          <Badge
            className={cn(
              "text-xs font-normal",
              personnelAvailabilityBadgeClass(personnel.availability_status),
            )}
          >
            {t(`status.${personnel.availability_status}` as const)}
          </Badge>
        </div>
        <div className="text-sm">
          <span className="text-muted-foreground">{t("card.teamLabel")}: </span>
          <span>{personnel.team_name ?? "—"}</span>
        </div>
        <div className="text-sm">
          <span className="text-muted-foreground">{t("card.scheduleLabel")}: </span>
          <span>{personnel.schedule_name ?? "—"}</span>
        </div>
        <div className="text-sm">
          <span className="text-muted-foreground">{t("field.employmentType")}: </span>
          <span>{employmentLabel}</span>
          {employmentToReview ? <ReviewMark className="ml-1" /> : null}
        </div>
        {personnel.company_name ? (
          <div className="text-sm">
            <span className="text-muted-foreground">{t("card.companyLabel")}: </span>
            <span>{personnel.company_name}</span>
          </div>
        ) : null}
        <div className="text-sm">
          <span className="text-muted-foreground">{t("card.phoneLabel")}: </span>
          <span>{personnel.phone ?? "—"}</span>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="mt-auto w-full"
          onClick={onViewDetails}
        >
          {t("card.viewDetails")}
        </Button>
      </CardContent>
    </Card>
  );
}

interface PersonnelPickerComboboxProps {
  items: Personnel[];
  value: number | null;
  onChange: (personnelId: number | null) => void;
  placeholder?: string;
  disabled?: boolean;
  id?: string;
}

/**
 * One searchable control to pick a person: the field shows the chosen name, and opens a list with
 * its own search box (name or employee code). Not a search box above a separate select.
 */
export function PersonnelPickerCombobox({
  items,
  value,
  onChange,
  placeholder = "",
  disabled = false,
  id,
}: PersonnelPickerComboboxProps) {
  const { t } = useTranslation("personnel");
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
        setQuery("");
      }
    };
    // Escape closes only this list: the window capture phase runs before the dialog's own document
    // capture listener, so the dialog (and its "discard changes?" prompt) never sees the key.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
      setQuery("");
    };
    document.addEventListener("mousedown", onDoc);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  // Keep the whole list on screen when the field sits near the bottom of a scrolling dialog.
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) listRef.current?.scrollIntoView({ block: "nearest" });
  }, [open]);

  const selected = useMemo(() => items.find((p) => p.id === value) ?? null, [items, value]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    const base = term
      ? items.filter((p) => `${p.full_name} ${p.employee_code}`.toLowerCase().includes(term))
      : items;
    return base.slice(0, 100);
  }, [items, query]);

  const pick = (next: number | null) => {
    onChange(next);
    setOpen(false);
    setQuery("");
  };

  return (
    <div ref={rootRef} className="relative w-full">
      <Button
        id={id}
        type="button"
        variant="outline"
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        disabled={disabled}
        className={cn(
          "h-auto w-full justify-between px-3 py-2 text-left font-normal",
          !selected && "text-text-muted",
        )}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="truncate">
          {selected ? `${selected.full_name} (${selected.employee_code})` : placeholder}
        </span>
        <ChevronsUpDown className="ml-2 shrink-0 opacity-50" />
      </Button>

      {open ? (
        <div
          ref={listRef}
          className="absolute left-0 right-0 top-full z-50 mt-1 rounded-card border border-surface-border bg-surface-1 p-2 shadow-lg"
        >
          <Input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={placeholder || t("picker.search")}
            className="mb-2 text-sm"
          />
          <ul
            role="listbox"
            className="max-h-60 overflow-auto rounded-tile border border-surface-border/80"
          >
            <li>
              <button
                type="button"
                className="flex w-full items-center gap-2 px-2 py-2 text-left text-sm text-text-muted hover:bg-muted"
                onClick={() => pick(null)}
              >
                <Check
                  className={cn("h-4 w-4 shrink-0", value == null ? "opacity-100" : "opacity-0")}
                />
                {t("picker.none")}
              </button>
            </li>
            {filtered.length === 0 ? (
              <li className="px-2 py-3 text-center text-xs text-text-muted">{t("picker.empty")}</li>
            ) : (
              filtered.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={p.id === value}
                    className={cn(
                      "flex w-full items-center gap-2 px-2 py-2 text-left text-sm hover:bg-muted",
                      p.id === value && "bg-muted/80",
                    )}
                    onClick={() => pick(p.id)}
                  >
                    <Check
                      className={cn(
                        "h-4 w-4 shrink-0",
                        p.id === value ? "opacity-100" : "opacity-0",
                      )}
                    />
                    <span className="truncate">{p.full_name}</span>
                    <span className="ml-auto shrink-0 text-xs text-text-muted">
                      {p.employee_code}
                    </span>
                  </button>
                </li>
              ))
            )}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
