/**
 * UrgencySelect — picks a level of the shared DI / OT urgency scale (by code), most urgent
 * first, each option showing the plant's label and target times.
 */

import { useTranslation } from "react-i18next";

import { urgencyLevelLabel, useUrgencyScale } from "@/components/common/urgency/use-urgency-scale";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { UrgencyCode } from "@shared/ipc-types";

export interface UrgencySelectProps {
  value: string | null;
  onChange: (code: UrgencyCode) => void;
  id?: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
  /**
   * Least urgent rank that may be chosen (1 = most urgent): the less urgent levels are shown
   * disabled (a request flagged "sécurité" is urgent at least).
   */
  leastUrgentRank?: number;
}

export function UrgencySelect({
  value,
  onChange,
  id,
  placeholder,
  disabled = false,
  className,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
  leastUrgentRank,
}: UrgencySelectProps) {
  const { t } = useTranslation("common");
  const { levels, loading, error, language } = useUrgencyScale();
  const selected = levels.find((l) => l.code === value);
  const targets = (level: (typeof levels)[number]) =>
    level.response_target_hours != null && level.completion_target_hours != null
      ? t("urgency.targetsShort", {
          response: level.response_target_hours,
          completion: level.completion_target_hours,
        })
      : null;
  const selectedTargets = selected ? targets(selected) : null;

  return (
    <>
      <Select
        {...(value ? { value } : {})}
        onValueChange={(v) => onChange(v as UrgencyCode)}
        disabled={disabled || (loading && levels.length === 0)}
      >
        <SelectTrigger
          {...(id ? { id } : {})}
          {...(className ? { className } : {})}
          aria-invalid={ariaInvalid}
          {...(ariaDescribedBy ? { "aria-describedby": ariaDescribedBy } : {})}
        >
          {/* The closed field names the level only: its two-line list entry would be cut there. */}
          <SelectValue
            placeholder={loading ? t("urgency.loading") : (placeholder ?? t("urgency.placeholder"))}
          >
            {selected ? urgencyLevelLabel(selected, language) : undefined}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {levels.map((level) => (
            <SelectItem
              key={level.code}
              value={level.code}
              disabled={leastUrgentRank != null && level.rank > leastUrgentRank}
            >
              <span className="flex flex-col">
                <span>{urgencyLevelLabel(level, language)}</span>
                {targets(level) ? (
                  <span className="text-[11px] text-text-muted">{targets(level)}</span>
                ) : null}
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {selectedTargets ? <p className="mt-1 text-xs text-text-muted">{selectedTargets}</p> : null}
      {error ? (
        <p className="mt-1 text-xs text-status-danger" role="alert">
          {t("urgency.loadError")}
        </p>
      ) : null}
    </>
  );
}
