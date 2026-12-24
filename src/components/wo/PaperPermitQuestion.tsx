/**
 * The question asked before the work when its permit is handled on paper (`lib/paper-permit.ts`):
 * one tap, never pre-selected. `usePaperPermitQuestion` makes the call without a confirmation; when
 * the engine asks for one, the dialog shows and the call is made again with the answer. Closing the
 * dialog does nothing.
 *
 * An answer counts for one order only: when the screen shows another order, or is closed, the
 * question goes away unconfirmed, and a refusal that comes back late asks nothing.
 */
import { HardHat } from "lucide-react";
import { type ReactElement, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { usePermitTypeName } from "@/components/permits/permit-type-name";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { type PaperPermitQuestion, paperPermitQuestion } from "@/lib/paper-permit";
import type { WorkOrder } from "@shared/ipc-types";

/** What the person answered; null when they closed the dialog. */
export type PaperPermitAnswer = "in_place" | "not_yet" | null;

/** The order the question is about; none for a dépannage, which has no order yet. */
export type PaperPermitOrder = Pick<WorkOrder, "id" | "code"> | null;

interface Asked {
  orderId: number | null;
  question: PaperPermitQuestion;
  answer: (answer: PaperPermitAnswer) => void;
}

export interface PaperPermitAsk {
  /** Asks and waits for the answer. */
  ask: (question: PaperPermitQuestion) => Promise<PaperPermitAnswer>;
  /**
   * Runs `attempt(false)` and, when the engine asks for the paper permit and the person confirms
   * it, `attempt(true)`. Null when it was not confirmed: nothing was done.
   *
   * `beforeAsk` runs once the engine has asked and before the person sees the question: reads the
   * order again where the refused attempt may itself have changed it.
   */
  withPaperPermit: <T>(
    attempt: (confirmed: boolean) => Promise<T>,
    beforeAsk?: () => Promise<void>,
  ) => Promise<T | null>;
  /** To render once in the screen. */
  dialog: ReactElement;
}

/**
 * `order`: the order on screen, named in the question. `notYetHint`: what "Pas encore" does here,
 * when it does more than nothing.
 */
export function usePaperPermitQuestion(
  order: PaperPermitOrder,
  notYetHint?: string,
): PaperPermitAsk {
  const { t } = useTranslation("ot");
  const typeName = usePermitTypeName();
  const [asked, setAsked] = useState<Asked | null>(null);
  const pending = useRef<Asked | null>(null);
  const orderId = order?.id ?? null;
  /** The order on screen now; undefined once the screen is closed. */
  const shown = useRef<number | null | undefined>(orderId);

  const settle = useCallback((answer: PaperPermitAnswer) => {
    const current = pending.current;
    pending.current = null;
    setAsked(null);
    current?.answer(answer);
  }, []);
  // Another order on screen, or the screen closed, with the question open: not confirmed.
  useEffect(() => {
    shown.current = orderId;
    return () => {
      shown.current = undefined;
      settle(null);
    };
  }, [orderId, settle]);

  const ask = useCallback(
    (question: PaperPermitQuestion) =>
      new Promise<PaperPermitAnswer>((answer) => {
        pending.current?.answer(null);
        pending.current = { orderId: shown.current ?? null, question, answer };
        setAsked(pending.current);
      }),
    [],
  );
  const withPaperPermit = useCallback(
    async <T,>(
      attempt: (confirmed: boolean) => Promise<T>,
      beforeAsk?: () => Promise<void>,
    ): Promise<T | null> => {
      const askedFor = shown.current;
      try {
        return await attempt(false);
      } catch (err) {
        const question = paperPermitQuestion(err);
        if (!question) throw err;
        await beforeAsk?.();
        if (askedFor === undefined || shown.current !== askedFor) return null;
        return (await ask(question)) === "in_place" ? await attempt(true) : null;
      }
    },
    [ask],
  );

  const types = (asked?.question.types ?? []).map((p) => typeName(p.code, p.name)).join(", ");
  const dialog = (
    <Dialog
      open={asked !== null && asked.orderId === orderId}
      onOpenChange={(open) => {
        if (!open) settle(null);
      }}
    >
      <DialogContent className="max-w-md" data-testid="paper-permit-question">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <HardHat className="h-5 w-5 shrink-0" aria-hidden />
            {[t("paperPermit.title"), order?.code].filter(Boolean).join(" · ")}
          </DialogTitle>
          <DialogDescription>
            {types ? t("paperPermit.questionTypes", { types }) : t("paperPermit.question")}
          </DialogDescription>
        </DialogHeader>
        {notYetHint ? <p className="text-xs text-text-muted">{notYetHint}</p> : null}
        <DialogFooter>
          <Button variant="outline" onClick={() => settle("not_yet")}>
            {t("paperPermit.notYet")}
          </Button>
          <Button onClick={() => settle("in_place")}>{t("paperPermit.inPlace")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  return { ask, withPaperPermit, dialog };
}
