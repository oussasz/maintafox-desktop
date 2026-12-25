import * as React from "react";
import { useTranslation } from "react-i18next";

import { Input, type InputProps } from "@/components/ui/input";
import { parseTimeInput } from "@/lib/date-input";
import { cn } from "@/lib/utils";

export type TimeInputProps = Omit<InputProps, "type" | "step" | "value" | "onChange" | "size"> & {
  /** Controlled value in `HH:mm` (24h). Empty string when unset. */
  value: string;
  onChange: (value: string) => void;
  /** `sm`: smaller text in compact dialogs; the field stays the one control height (34). */
  size?: "sm" | "md";
};

const HELD = "maintafox:bad-time-held";

/**
 * Call first in a save that reads a time field. True while a typed time cannot be read: the save
 * must stop, and the field says why. Without it the form would save with neither date nor time.
 */
export function holdForBadTime(): boolean {
  // A field behind an open dialog (aria-hidden) or in a hidden part belongs to another save.
  const field = [
    ...document.querySelectorAll<HTMLInputElement>("input[data-bad-time]:not(:disabled)"),
  ].find((el) => !el.closest('[aria-hidden="true"], [hidden]'));
  if (!field) return false;
  field.dispatchEvent(new Event(HELD));
  field.focus();
  return true;
}

/**
 * Time of day on a 24-hour clock, typed as `HH:mm` (also `8h05`, `0805`). Replaces the native
 * time input, which shows AM/PM according to the Windows region. The value stays `HH:mm`.
 */
export const TimeInput = React.forwardRef<HTMLInputElement, TimeInputProps>(
  ({ className, value, onChange, disabled, size = "md", placeholder, onBlur, ...props }, ref) => {
    const { t } = useTranslation("common");
    const [draft, setDraft] = React.useState(value);
    const draftRef = React.useRef(draft);
    draftRef.current = draft;

    // A value changed from outside replaces the text; text that already reads as the current
    // value is left as typed.
    React.useEffect(() => {
      if ((parseTimeInput(draftRef.current) ?? "") !== value) setDraft(value);
    }, [value]);

    const typed = parseTimeInput(draft);
    const invalid = draft.trim() !== "" && typed == null;
    // The words come once the person leaves the field or tries to save, not while they type.
    const [told, setTold] = React.useState(false);
    React.useEffect(() => {
      if (!invalid) setTold(false);
    }, [invalid]);
    const messageId = React.useId();
    const inputRef = React.useRef<HTMLInputElement | null>(null);
    React.useImperativeHandle(ref, () => inputRef.current as HTMLInputElement);
    React.useEffect(() => {
      const node = inputRef.current;
      const show = () => setTold(true);
      node?.addEventListener(HELD, show);
      return () => node?.removeEventListener(HELD, show);
    }, []);

    function onText(next: string) {
      // Digits and one separator only; a colon is added after an hour typed with two digits, so a
      // separator typed right after it is not doubled.
      let text = next
        .replace(/[^0-9:hH]/g, "")
        .replace(/([:hH])[:hH]+/g, "$1")
        .slice(0, 5);
      if (/^([01]\d|2[0-3])$/.test(text) && draft.length < text.length) text = `${text}:`;
      setDraft(text);
      const parsed = /^\d{1,2}[:hH]\d{2}$|^\d{3,4}$/.test(text) ? parseTimeInput(text) : null;
      if (parsed) {
        if (parsed !== value) onChange(parsed);
      } else if (value !== "") {
        onChange("");
      }
    }

    const input = (
      <Input
        ref={inputRef}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        value={draft}
        disabled={disabled}
        placeholder={placeholder ?? t("dateField.timePlaceholder")}
        aria-label={t("dateField.timeLabel")}
        {...props}
        aria-invalid={invalid || undefined}
        aria-describedby={told ? messageId : undefined}
        data-bad-time={invalid || undefined}
        title={invalid ? t("dateField.invalidTime") : undefined}
        maxLength={5}
        className={cn(
          "font-mono tabular-nums",
          size === "sm" && "text-sm",
          invalid && "border-destructive focus-visible:ring-destructive",
          className,
        )}
        onChange={(e) => onText(e.target.value)}
        onBlur={(e) => {
          if (typed) setDraft(typed);
          else if (invalid) setTold(true);
          onBlur?.(e);
        }}
      />
    );

    // The field alone is returned while there is nothing to say, so layouts are unchanged.
    return (
      <>
        {input}
        {told ? (
          <p
            id={messageId}
            role="alert"
            className="mt-1 w-full basis-full text-xs text-destructive"
          >
            {t("dateField.invalidTime")}
          </p>
        ) : null}
      </>
    );
  },
);
TimeInput.displayName = "TimeInput";
