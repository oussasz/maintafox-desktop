import { Loader2 } from "lucide-react";
import { useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { AiMark } from "@/components/ai/AiMark";
import { CodingNeedsStandard } from "@/components/ai/CodingNeedsStandard";
import { canProposeCoding, fieldAssistState } from "@/components/ai/field-assist";
import { Button } from "@/components/ui/button";
import { PermissionContext } from "@/contexts/PermissionContext";
import { appErrorReason } from "@/lib/app-error";
import { type CodingProposal, cancelAnswer, structureWorkOrder } from "@/services/ai-service";
import { useAiStore } from "@/store/ai-store";
import { P } from "@shared/rbac/permissions.generated";

type Phase =
  | { kind: "idle" }
  | { kind: "working"; requestId: string }
  | { kind: "notice"; text: string };

/**
 * "IA" beside "Codage de la défaillance" at close-out (OT structurer): proposes the coding from what
 * is written in the window. Only the empty fields are filled, each marked "Suggestion IA"; nothing
 * is saved until the person clicks Enregistrer.
 */
export function WoCodingAssist({
  woId,
  text,
  disabled,
  onProposal,
}: {
  woId: number;
  /** What the window holds now: title, description, narrative, cause, action. */
  text: () => string;
  disabled?: boolean;
  /** Applies the proposal to the empty fields; returns how many it filled. */
  onProposal: (proposal: CodingProposal) => number;
}) {
  const { t } = useTranslation("assistant");
  const permissions = useContext(PermissionContext);
  const status = useAiStore((s) => s.status);
  const state = fieldAssistState(
    status,
    permissions?.can(P.IA_USE) ?? false,
    permissions?.can(P.IA_MANAGE) ?? false,
  );
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  // The answer may come a minute later: it is applied with the window as it is then (the fields
  // the person filled meanwhile stay theirs), and dropped if another work order is open.
  const latest = useRef({ woId, onProposal });
  latest.current = { woId, onProposal };

  // A proposal still being prepared is stopped when the window goes away.
  const working = useRef<string | null>(null);
  useEffect(
    () => () => {
      if (working.current) void cancelAnswer(working.current).catch(() => undefined);
    },
    [],
  );

  // Another work order opened in the same window: the question asked for the previous one stops.
  useEffect(() => {
    setPhase({ kind: "idle" });
    return () => {
      if (working.current) void cancelAnswer(working.current).catch(() => undefined);
      working.current = null;
    };
  }, [woId]);

  if (state === "hidden") return null;
  if (!canProposeCoding(status)) return <CodingNeedsStandard className="text-right" />;

  const run = async () => {
    const requestId = crypto.randomUUID();
    const askedFor = woId;
    working.current = requestId;
    setPhase({ kind: "working", requestId });
    try {
      const outcome = await structureWorkOrder({ requestId, woId, text: text() });
      if (latest.current.woId !== askedFor) {
        setPhase({ kind: "idle" });
      } else if (outcome.status === "cancelled") {
        setPhase({ kind: "idle" });
      } else if (outcome.status === "proposed" && outcome.proposal) {
        const filled = latest.current.onProposal(outcome.proposal);
        setPhase(
          filled > 0
            ? { kind: "notice", text: t("coding.filled", { count: filled }) }
            : { kind: "notice", text: t("coding.nothingEmpty") },
        );
      } else {
        setPhase({
          kind: "notice",
          text: t(outcome.status === "noCatalogue" ? "coding.noCatalogue" : "coding.nothingFound"),
        });
      }
    } catch (err) {
      if (latest.current.woId === askedFor) setPhase({ kind: "notice", text: appErrorReason(err) });
    } finally {
      working.current = null;
    }
  };

  const ready = state === "ready" && !disabled;
  const title =
    state === "install"
      ? t("field.install")
      : state === "unavailable"
        ? t("field.unavailable")
        : t("coding.hint");

  return (
    <div className="flex min-w-0 items-center gap-f8">
      {/* Always in the accessibility tree (sr-only while empty), so a screen reader announces the
          notice when its text arrives; a long error wraps rather than being cut. */}
      <span
        className="min-w-0 text-right text-xs text-muted-foreground empty:sr-only"
        role="status"
        aria-live="polite"
      >
        {phase.kind === "notice" ? phase.text : ""}
      </span>
      {phase.kind === "working" ? (
        <>
          <Loader2
            className="h-f13 w-f13 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
            aria-hidden
          />
          <span className="truncate text-xs text-muted-foreground">{t("coding.working")}</span>
          <Button
            type="button"
            variant="ghost"
            size="compact"
            onClick={() => void cancelAnswer(phase.requestId).catch(() => undefined)}
          >
            {t("field.stop")}
          </Button>
        </>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="compact"
          className="shrink-0 gap-f5"
          disabled={!ready}
          title={title}
          onClick={() => void run()}
          data-testid="wo-coding-assist"
        >
          <AiMark className={ready ? "!h-f13 !w-f13" : "!h-f13 !w-f13 opacity-40 grayscale"} />
          {t("coding.propose")}
        </Button>
      )}
    </div>
  );
}
