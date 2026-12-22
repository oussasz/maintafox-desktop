import { AlertTriangle, Check, Plus, X } from "lucide-react";
import { useState } from "react";

import { listParts, markPartNotUsed, recordPartUsage } from "@/services/wo-execution-service";
import type { ReferenceValue, WoExecPart } from "@shared/ipc-types";

import { useMobileT } from "../../i18n";
import { useBackStep } from "../../lib/back-steps";
import { isolate } from "../../lib/bidi";
import { readReference } from "../../lib/execution";
import { formatQuantity, parseQuantity } from "../../lib/format";
import { type UserError, toUserError } from "../../lib/user-error";
import { ErrorBanner } from "../../ui/feedback";
import {
  Actions,
  Banner,
  Button,
  PickerRow,
  Row,
  Section,
  Sheet,
  TextAreaCell,
  TextCell,
} from "../../ui/kit";

import { AddPartSheet } from "./AddPartSheet";
import { RefusalBanner } from "./RefusalBanner";
import type { RunAction } from "./run-action";

type Editing = { kind: "used" | "notUsed"; part: WoExecPart } | { kind: "add" } | null;

/** A part line's code: the line's reference, else the article's code. */
const partCode = (part: WoExecPart): string => part.article_ref || part.article_label || "—";

/** A part's name: the article's, else (a free-text line) what was written on the line. */
const partName = (part: WoExecPart): string => part.article_name || partCode(part);

const isPending = (part: WoExecPart): boolean =>
  (part.consumption_status ?? "pending") === "pending" && (part.quantity_used ?? 0) <= 0;

/**
 * The parts of the work order: each planned line is declared used (with the quantity) or not used
 * (with a reason), and a part that was not planned is taken from the site's stock list. Stock
 * movements, "à sortir" and what is refused are the engine's.
 */
export function PartsSection({
  woId,
  userId,
  parts,
  canRecord,
  run,
  busy,
  refusal,
  clearRefusal,
}: {
  woId: number;
  userId: number;
  parts: WoExecPart[];
  canRecord: boolean;
  run: RunAction;
  busy: boolean;
  refusal: string[] | null;
  clearRefusal: () => void;
}) {
  const { t, language } = useMobileT();
  const [editing, setEditing] = useState<Editing>(null);
  const [quantity, setQuantity] = useState("");
  const [reasons, setReasons] = useState<ReferenceValue[] | null>(null);
  const [reason, setReason] = useState("");
  const [comment, setComment] = useState("");
  const [error, setError] = useState<UserError | null>(null);
  /** The open line was found declared elsewhere when it was about to be saved. */
  const [takenElsewhere, setTakenElsewhere] = useState(false);
  const close = () => setEditing(null);
  useBackStep(editing !== null && editing.kind !== "add", close);

  const lines = parts.filter((part) => part.consumption_status !== "cancelled");
  if (!canRecord && lines.length === 0) return null;

  const openUsed = (part: WoExecPart) => {
    clearRefusal();
    setTakenElsewhere(false);
    setQuantity(String(part.quantity_planned));
    setEditing({ kind: "used", part });
  };
  const openNotUsed = (part: WoExecPart) => {
    clearRefusal();
    setTakenElsewhere(false);
    setReason("");
    setComment("");
    setError(null);
    setEditing({ kind: "notUsed", part });
    readReference("work.part_unused_reason")
      .then(setReasons)
      .catch((err: unknown) => setError(toUserError(err, "exec.partReasons")));
  };

  // Number and unit stay together, in this order, inside an Arabic sentence too.
  const amount = (value: number, part: WoExecPart) =>
    isolate([formatQuantity(value, language), part.unit_symbol].filter(Boolean).join(" "));

  const state = (part: WoExecPart): string => {
    const out: string[] = [];
    if (part.consumption_status === "not_used") {
      out.push(t("parts.notUsed"));
      if (part.not_used_reason_label) out.push(part.not_used_reason_label);
    } else if (!isPending(part)) {
      out.push(t("parts.used", { qty: amount(part.quantity_used ?? 0, part) }));
      if (part.pending_issue_qty > 0) {
        out.push(t("parts.toIssue", { qty: amount(part.pending_issue_qty, part) }));
      }
    } else {
      out.push(t("parts.planned", { qty: amount(part.quantity_planned, part) }));
    }
    if (part.is_non_stock) {
      out.push(
        t("parts.received", {
          received: formatQuantity(part.non_stock_received_qty, language),
          planned: formatQuantity(part.quantity_planned, language),
        }),
      );
    }
    return out.join(" · ");
  };

  const used = editing?.kind === "used" ? parseQuantity(quantity) : null;

  /**
   * Declares the open line, after reading it again: the engine takes no version here, so a line
   * declared meanwhile (on a PC, by a colleague) would be replaced, and stock moved back.
   */
  const declare = async (part: WoExecPart, action: () => Promise<unknown>) => {
    let taken = false;
    const ok = await run("exec.parts", async () => {
      const fresh = (await listParts(woId)).find((line) => line.id === part.id);
      if (!fresh || !isPending(fresh) || fresh.consumption_status === "not_used") {
        taken = true;
        return;
      }
      await action();
    });
    if (taken) setTakenElsewhere(true);
    else if (ok) close();
  };
  const saveUsed = async () => {
    if (editing?.kind !== "used" || used === null) return;
    const { part } = editing;
    await declare(part, () => recordPartUsage(part.id, used));
  };
  const saveNotUsed = async () => {
    if (editing?.kind !== "notUsed" || !reason) return;
    const { part } = editing;
    await declare(part, () =>
      markPartNotUsed({
        wo_part_id: part.id,
        not_used_reason_id: Number(reason),
        not_used_comment: comment.trim() || null,
        actor_id: userId,
      }),
    );
  };

  const current =
    editing && editing.kind !== "add" ? lines.find((line) => line.id === editing.part.id) : null;
  const takenNotice = takenElsewhere ? (
    <Banner
      tone="warning"
      alert
      icon={<AlertTriangle size={22} aria-hidden />}
      title={t("parts.takenElsewhere")}
    >
      {current ? <p className="mf-banner__line">{state(current)}</p> : null}
    </Banner>
  ) : null;

  return (
    <>
      <Section header={t("parts.title")} label={t("parts.title")} list>
        {lines.length === 0 ? (
          <li>
            <Row title={t("parts.none")} />
          </li>
        ) : null}
        {lines.map((part) => {
          const open = canRecord && isPending(part) && part.consumption_status !== "not_used";
          // A hors-stock part is used when it is received; only "not used" is left to declare,
          // and only for a planned line of which nothing came.
          const canUse = open && !part.is_non_stock;
          const canDrop =
            open &&
            (part.origin ?? "planned") === "planned" &&
            (!part.is_non_stock || part.non_stock_received_qty <= 0);
          return (
            <li key={part.id}>
              <Row
                title={<span className="mf-data">{partName(part)}</span>}
                subtitle={
                  part.article_name ? (
                    <>
                      <span className="mf-ltr">{partCode(part)}</span>
                      {` · ${state(part)}`}
                    </>
                  ) : (
                    state(part)
                  )
                }
              />
              {canUse || canDrop ? (
                <div className="mf-row-actions">
                  {canUse ? (
                    <Button
                      variant="tinted"
                      disabled={busy}
                      aria-label={`${t("parts.markUsed")} : ${partName(part)}`}
                      onClick={() => openUsed(part)}
                    >
                      <Check size={18} aria-hidden />
                      {t("parts.markUsed")}
                    </Button>
                  ) : null}
                  {canDrop ? (
                    <Button
                      variant="gray"
                      disabled={busy}
                      aria-label={`${t("parts.markNotUsed")} : ${partName(part)}`}
                      onClick={() => openNotUsed(part)}
                    >
                      <X size={18} aria-hidden />
                      {t("parts.markNotUsed")}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </Section>

      {canRecord ? (
        <Actions>
          <Button
            variant="gray"
            disabled={busy}
            onClick={() => {
              clearRefusal();
              setEditing({ kind: "add" });
            }}
          >
            <Plus size={18} aria-hidden />
            {t("parts.add")}
          </Button>
        </Actions>
      ) : null}

      <Sheet
        open={editing?.kind === "used"}
        title={t("parts.markUsed")}
        onClose={close}
        closeLabel={t("common.close")}
      >
        <RefusalBanner lines={refusal} />
        {takenNotice}
        <Section
          footer={used === null ? t("parts.quantityInvalid") : null}
          header={
            editing?.kind === "used" ? (
              <span className="mf-data">{partName(editing.part)}</span>
            ) : null
          }
        >
          <TextCell
            label={t("parts.quantity")}
            inputMode="decimal"
            value={quantity}
            onChange={(e) => setQuantity(e.target.value)}
          />
        </Section>
        <Actions>
          <Button
            variant="go"
            disabled={busy || used === null || takenElsewhere}
            onClick={() => void saveUsed()}
          >
            {t("parts.save")}
          </Button>
        </Actions>
      </Sheet>

      <Sheet
        open={editing?.kind === "notUsed"}
        title={t("parts.markNotUsed")}
        onClose={close}
        closeLabel={t("common.close")}
      >
        <RefusalBanner lines={refusal} />
        {error ? <ErrorBanner error={error} /> : null}
        {takenNotice}
        <Section
          header={
            editing?.kind === "notUsed" ? (
              <span className="mf-data">{partName(editing.part)}</span>
            ) : null
          }
        >
          <PickerRow
            label={t("parts.reason")}
            placeholder={t("common.choose")}
            options={(reasons ?? []).map((r) => ({ value: String(r.id), label: r.label }))}
            value={reason}
            onChange={setReason}
          />
          <TextAreaCell
            label={t("parts.comment")}
            value={comment}
            maxLength={500}
            onChange={(e) => setComment(e.target.value)}
          />
        </Section>
        <Actions>
          <Button
            variant="go"
            disabled={busy || !reason || takenElsewhere}
            onClick={() => void saveNotUsed()}
          >
            {t("parts.save")}
          </Button>
        </Actions>
      </Sheet>

      <AddPartSheet
        open={editing?.kind === "add"}
        woId={woId}
        onClose={close}
        run={run}
        busy={busy}
        refusal={refusal}
      />
    </>
  );
}
