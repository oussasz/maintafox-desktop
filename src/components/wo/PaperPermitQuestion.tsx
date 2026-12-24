/**
 * The question asked before the work when its permit is handled on paper (`lib/paper-permit.ts`):
 * one tap, never pre-selected. `usePaperPermitQuestion` makes the call without a confirmation; when
 * the engine asks for one, the dialog shows and the call is made again with the answer. Closing the
 * dialog does nothing.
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

/** What the person answered; null when they closed the dialog. */
export type PaperPermitAnswer = "in_place" | "not_yet" | null;

interface Asked {
  question: PaperPermitQuestion;
  answer: (answer: PaperPermitAnswer) => void;
}

export interface PaperPermitAsk {
  /** Asks and waits for the answer. */
  ask: (question: PaperPermitQuestion) => Promise<PaperPermitAnswer>;
  /**
   * Runs `attempt(false)` and, when the engine asks for the paper permit and the person confirms
   * it, `attempt(true)`. Null when it was not confirmed: nothing was done.
   */
  withPaperPermit: <T>(attempt: (confirmed: boolean) => Promise<T>) => Promise<T | null>;
  /** To render once in the screen. */
  dialog: ReactElement;
}

/** `notYetHint`: what "Pas encore" does here, when it does more than nothing. */
export function usePaperPermitQuestion(notYetHint?: string): PaperPermitAsk {
  const { t } = useTranslation("ot");
  const typeName = usePermitTypeName();
  const [asked, setAsked] = useState<Asked | null>(null);
  const pending = useRef<Asked | null>(null);

  const settle = useCallback((answer: PaperPermitAnswer) => {
    const current = pending.current;
    pending.current = null;
    setAsked(null);
    current?.answer(answer);
  }, []);
  // A screen closed with the question open: not confirmed.
  useEffect(
    () => () => {
      pending.current?.answer(null);
      pending.current = null;
    },
    [],
  );

  const ask = useCallback(
    (question: PaperPermitQuestion) =>
      new Promise<PaperPermitAnswer>((answer) => {
        pending.current?.answer(null);
        pending.current = { question, answer };
        setAsked(pending.current);
      }),
    [],
  );
  const withPaperPermit = useCallback(
    async <T,>(attempt: (confirmed: boolean) => Promise<T>): Promise<T | null> => {
      try {
        return await attempt(false);
      } catch (err) {
        const question = paperPermitQuestion(err);
        if (!question) throw err;
        return (await ask(question)) === "in_place" ? await attempt(true) : null;
      }
    },
    [ask],
  );

  const types = (asked?.question.types ?? []).map((p) => typeName(p.code, p.name)).join(", ");
  const dialog = (
    <Dialog
      open={asked !== null}
      onOpenChange={(open) => {
        if (!open) settle(null);
      }}
    >
      <DialogContent className="max-w-md" data-testid="paper-permit-question">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <HardHat className="h-5 w-5 shrink-0" aria-hidden />
            {t("paperPermit.title")}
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
