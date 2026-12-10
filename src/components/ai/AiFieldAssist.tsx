import { Loader2 } from "lucide-react";
import { type ReactNode, type RefObject, useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { AiMark } from "@/components/ai/AiMark";
import {
  fieldAssistState,
  hasAssistableText,
  replaceFieldText,
} from "@/components/ai/field-assist";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { PermissionContext } from "@/contexts/PermissionContext";
import { appErrorReason } from "@/lib/app-error";
import { cn } from "@/lib/utils";
import { type AssistMode, assistText, cancelAnswer } from "@/services/ai-service";
import { useAiStore } from "@/store/ai-store";
import { P } from "@shared/rbac/permissions.generated";

const MODES: AssistMode[] = ["correct", "rephrase", "complete"];

type Phase =
  | { kind: "idle" }
  | { kind: "working"; requestId: string; mode: AssistMode }
  | { kind: "proposal"; mode: AssistMode; original: string; text: string }
  | { kind: "notice"; text: string };

/**
 * "IA" in a long text field (owner decision 2026-12-09): Corriger, Reformuler or Compléter what
 * the person wrote. The proposal shows under the field with Accepter / Refuser; accepting only
 * replaces the field's text, and the person saves as usual. The AI never writes by itself.
 */
export function AiFieldAssist({
  fieldRef,
  disabled,
  corner,
  children,
}: {
  fieldRef: RefObject<HTMLTextAreaElement | null>;
  disabled?: boolean | undefined;
  /** The field's own small text (a character count), shown before the mark. */
  corner?: ReactNode;
  children: ReactNode;
}) {
  const { t, i18n } = useTranslation("assistant");
  // Read softly: a form shown outside the signed-in shell (tests, previews) simply has no assist.
  const permissions = useContext(PermissionContext);
  const status = useAiStore((s) => s.status);
  const state = fieldAssistState(
    status,
    permissions?.can(P.IA_USE) ?? false,
    permissions?.can(P.IA_MANAGE) ?? false,
  );
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [hasText, setHasText] = useState(false);

  // A proposal still being written is stopped when the field goes away.
  const working = useRef<string | null>(null);
  useEffect(
    () => () => {
      if (working.current) void cancelAnswer(working.current).catch(() => undefined);
    },
    [],
  );

  // The same wrapper in every state: the field is never remounted when the AI becomes ready.
  if (state === "hidden") {
    return (
      <div className="w-full">
        <div className="relative">
          {children}
          {corner == null ? null : (
            <div className="pointer-events-none absolute bottom-f5 right-f8">{corner}</div>
          )}
        </div>
      </div>
    );
  }

  const currentText = (): string => fieldRef.current?.value ?? "";

  const run = async (mode: AssistMode) => {
    const original = currentText();
    if (!hasAssistableText(original)) return;
    const requestId = crypto.randomUUID();
    working.current = requestId;
    setPhase({ kind: "working", requestId, mode });
    try {
      const outcome = await assistText({
        requestId,
        mode,
        text: original,
        language: (i18n.resolvedLanguage ?? i18n.language ?? "fr").startsWith("fr") ? "fr" : "en",
      });
      switch (outcome.status) {
        case "proposed":
          setPhase(
            outcome.proposal
              ? { kind: "proposal", mode, original, text: outcome.proposal }
              : { kind: "idle" },
          );
          break;
        case "cancelled":
          setPhase({ kind: "idle" });
          break;
        case "nothingMissing":
          setPhase({
            kind: "notice",
            text: t(mode === "complete" ? "field.nothingMissing" : "field.nothingToChange"),
          });
          break;
        case "rejected":
          setPhase({ kind: "notice", text: t("field.rejected") });
          break;
        default:
          setPhase({ kind: "notice", text: t(`refusal.${outcome.status}`) });
      }
    } catch (err) {
      setPhase({ kind: "notice", text: appErrorReason(err) });
    } finally {
      working.current = null;
    }
  };

  const accept = () => {
    const field = fieldRef.current;
    if (phase.kind !== "proposal" || !field) return;
    if (field.disabled || field.readOnly) {
      setPhase({ kind: "idle" });
      return;
    }
    // Typed meanwhile: the proposal no longer matches the field.
    if (currentText() !== phase.original) {
      setPhase({ kind: "notice", text: t("field.changed") });
      return;
    }
    // Setting the value from code skips the field's own length limit: checked here.
    if (field.maxLength > 0 && phase.text.length > field.maxLength) {
      setPhase({ kind: "notice", text: t("field.tooLong", { max: field.maxLength }) });
      return;
    }
    replaceFieldText(field, phase.text);
    field.focus();
    setPhase({ kind: "idle" });
  };

  const markTitle =
    state === "install"
      ? t("field.install")
      : state === "unavailable"
        ? t("field.unavailable")
        : t("field.trigger");
  const mark = (
    <AiMark
      className={cn(
        "!h-f13 !w-f13 transition-transform motion-reduce:transition-none",
        state === "ready" && !disabled && "group-hover:scale-125",
        (state !== "ready" || disabled) && "opacity-40 grayscale",
      )}
    />
  );

  return (
    <div className="w-full">
      <div className="relative">
        {children}
        <div className="absolute bottom-f5 right-f8 flex items-center gap-f5">
          {corner == null ? null : <span className="pointer-events-none">{corner}</span>}
          {phase.kind === "working" ? (
            <Loader2
              className="h-f13 w-f13 animate-spin text-muted-foreground motion-reduce:animate-none"
              aria-label={t("field.working")}
            />
          ) : state === "ready" && !disabled ? (
            <DropdownMenu
              onOpenChange={(open) => open && setHasText(hasAssistableText(currentText()))}
            >
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="group flex items-center rounded-sm p-f2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  aria-label={markTitle}
                  title={markTitle}
                  data-testid="ai-field-assist"
                >
                  {mark}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-[13rem]">
                {hasText ? (
                  MODES.map((mode) => (
                    <DropdownMenuItem
                      key={mode}
                      onSelect={() => void run(mode)}
                      title={t(`field.${mode}Hint`)}
                      data-testid={`ai-field-assist-${mode}`}
                    >
                      {t(`field.${mode}`)}
                    </DropdownMenuItem>
                  ))
                ) : (
                  <DropdownMenuItem disabled>{t("field.writeFirst")}</DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <span className="flex p-f2" title={markTitle} data-testid="ai-field-assist">
              {mark}
            </span>
          )}
        </div>
      </div>
      {phase.kind === "working" ? (
        <div className="mt-f5 flex items-center justify-end gap-f8 text-xs text-muted-foreground">
          <span className="truncate">{t("field.working")}</span>
          <Button
            type="button"
            variant="ghost"
            size="compact"
            onClick={() => void cancelAnswer(phase.requestId).catch(() => undefined)}
          >
            {t("field.stop")}
          </Button>
        </div>
      ) : null}
      {phase.kind === "proposal" ? (
        <div
          className="mt-f5 rounded-tile border border-border bg-muted/40 p-f8"
          data-testid="ai-field-proposal"
        >
          <div className="mb-f5 flex items-center gap-f5 text-xs font-medium text-muted-foreground">
            <AiMark className="!h-f13 !w-f13" />
            <span className="truncate">{t(`field.${phase.mode}`)}</span>
          </div>
          <p className="whitespace-pre-wrap break-words text-sm">{phase.text}</p>
          <div className="mt-f8 flex justify-end gap-f8">
            <Button
              type="button"
              variant="ghost"
              size="compact"
              onClick={() => setPhase({ kind: "idle" })}
            >
              {t("field.refuse")}
            </Button>
            <Button type="button" size="compact" onClick={accept}>
              {t("field.accept")}
            </Button>
          </div>
        </div>
      ) : null}
      {phase.kind === "notice" ? (
        <div
          className="mt-f5 flex items-center justify-end gap-f8 text-xs text-muted-foreground"
          role="status"
        >
          <span className="min-w-0">{phase.text}</span>
          <Button
            type="button"
            variant="ghost"
            size="compact"
            onClick={() => setPhase({ kind: "idle" })}
          >
            {t("field.close")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
