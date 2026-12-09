import { ArrowUp, Square, X } from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";

import { AiMark, PersonaHead } from "@/components/ai/AiMark";
import { AnswerItems, PlantCards } from "@/components/ai/AnswerView";
import { AssetPicker } from "@/components/assets/AssetPicker";
import { ModulePageShell } from "@/components/layout/ModulePageShell";
import { Button } from "@/components/ui/button";
import { HelpHint } from "@/components/ui/help-hint";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { appErrorReason } from "@/lib/app-error";
import {
  type AiContextRef,
  type AiItem,
  type AiSource,
  type ChatMessage,
  type Persona,
  askAssistant,
  cancelAnswer,
  warmUpAssistant,
} from "@/services/ai-service";
import { getWo, listWos } from "@/services/wo-service";
import { useAiStore } from "@/store/ai-store";
import type { AssetSearchResult, WorkOrder } from "@shared/ipc-types";

interface Turn {
  role: "user" | "assistant";
  /** The question, or the answer's raw typed lines (sent back with the next question). */
  content: string;
  persona: Persona;
  /** Fixed refusal text instead of an answer. */
  notice?: "offTopic" | "forbiddenData" | "error" | undefined;
  /** The plant's records for this question. */
  cards?: AiSource[] | undefined;
  items?: AiItem[] | undefined;
  /** The line being written. */
  partial?: string | undefined;
  stopped?: boolean | undefined;
}

interface Attached {
  ref: AiContextRef;
  label: string;
}

function newRequestId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random()}`;
}

function woLabel(wo: Pick<WorkOrder, "code" | "title">): string {
  return `${wo.code} — ${wo.title}`;
}

/** Work-order search for the context panel (the person's own list rights apply). */
function WoSearch({ onPick }: { onPick: (wo: WorkOrder) => void }) {
  const { t } = useTranslation("assistant");
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<WorkOrder[]>([]);
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setItems([]);
      return;
    }
    let stale = false;
    const timer = window.setTimeout(() => {
      listWos({ search: q, limit: 8, offset: 0 })
        .then((page) => {
          if (!stale) setItems(page.items);
        })
        .catch(() => {
          if (!stale) setItems([]);
        });
    }, 250);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [query]);
  return (
    <div className="space-y-f5">
      <Input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={t("context.searchWo")}
        aria-label={t("context.searchWo")}
      />
      {items.length > 0 ? (
        <ul className="max-h-60 overflow-y-auto rounded-lg border border-border">
          {items.map((wo) => (
            <li key={wo.id}>
              <button
                type="button"
                className="line-clamp-2 w-full break-words px-f13 py-f8 text-left text-sm hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-none"
                onClick={() => {
                  onPick(wo);
                  setQuery("");
                }}
              >
                {woLabel(wo)}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function AssistantPage() {
  const { t } = useTranslation("assistant");
  const [params, setParams] = useSearchParams();
  const status = useAiStore((s) => s.status);
  const engine = useAiStore((s) => s.engine);
  const [persona, setPersona] = useState<Persona>(
    params.get("persona") === "marko" ? "marko" : "dalil",
  );
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [attached, setAttached] = useState<Attached | null>(null);
  const [contextKind, setContextKind] = useState<"workOrder" | "equipment">("workOrder");
  const [asset, setAsset] = useState<AssetSearchResult | null>(null);
  const [warmError, setWarmError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // A link from a work order or an equipment (`?wo=12`, `?equipment=3`) attaches it.
  useEffect(() => {
    const wo = Number(params.get("wo"));
    if (Number.isInteger(wo) && wo > 0) {
      getWo(wo)
        .then((r) => setAttached({ ref: { kind: "workOrder", id: wo }, label: woLabel(r.wo) }))
        .catch(() => undefined);
    }
    const eq = Number(params.get("equipment"));
    if (Number.isInteger(eq) && eq > 0) {
      setContextKind("equipment");
      setAttached({ ref: { kind: "equipment", id: eq }, label: params.get("label") ?? "" });
    }
    // Only on arrival: later changes come from the panel.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!status?.ready) return;
    warmUpAssistant().catch((err: unknown) => setWarmError(appErrorReason(err)));
  }, [status?.ready]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [turns]);

  const choosePersona = (next: string) => {
    const p: Persona = next === "marko" ? "marko" : "dalil";
    setPersona(p);
    const nextParams = new URLSearchParams(params);
    nextParams.set("persona", p);
    setParams(nextParams, { replace: true });
  };

  const send = useCallback(async () => {
    const question = draft.trim();
    if (!question || pendingId) return;
    const requestId = newRequestId();
    // A refused or failed exchange is left out entirely, its question too: only accepted
    // questions and their answers go back to the assistant.
    const history: ChatMessage[] = [
      ...turns
        .filter((x, i) => {
          const answer = x.role === "user" ? turns[i + 1] : x;
          return !answer?.notice && x.content.trim() !== "";
        })
        .map((x) => ({ role: x.role, content: x.content })),
      { role: "user", content: question },
    ];
    setDraft("");
    setPendingId(requestId);
    setWarmError(null);
    setTurns((prev) => [
      ...prev,
      { role: "user", content: question, persona },
      { role: "assistant", content: "", persona },
    ]);
    const patchLast = (patch: (turn: Turn) => Turn) =>
      setTurns((prev) => {
        const next = [...prev];
        const last = next[next.length - 1];
        if (last) next[next.length - 1] = patch(last);
        return next;
      });
    try {
      const outcome = await askAssistant(
        { requestId, persona, messages: history, context: attached?.ref ?? null },
        (event) => {
          if (event.kind === "starting") setStarting(true);
          if (event.kind === "cards") patchLast((x) => ({ ...x, cards: event.cards }));
          if (event.kind === "item") {
            setStarting(false);
            patchLast((x) => ({ ...x, items: [...(x.items ?? []), event.item], partial: "" }));
          }
          if (event.kind === "partial") {
            setStarting(false);
            patchLast((x) => ({ ...x, partial: event.text }));
          }
        },
      );
      const answered = outcome.gate === "maintenance";
      patchLast((x) => ({
        ...x,
        content: answered ? outcome.answer : "",
        notice:
          outcome.gate === "offTopic"
            ? "offTopic"
            : outcome.gate === "forbiddenData"
              ? "forbiddenData"
              : undefined,
        cards: answered ? (outcome.cards.length > 0 ? outcome.cards : x.cards) : undefined,
        items: answered ? outcome.items : undefined,
        partial: undefined,
        stopped: outcome.cancelled,
      }));
    } catch (err) {
      patchLast((x) => ({ ...x, notice: "error", content: appErrorReason(err) }));
    } finally {
      setPendingId(null);
      setStarting(false);
    }
  }, [draft, pendingId, turns, persona, attached]);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void send();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  };

  if (status && !status.ready) {
    return (
      <ModulePageShell headerLeft={<PageTitle />}>
        <p className="text-sm text-text-muted">{t("page.notReady")}</p>
      </ModulePageShell>
    );
  }

  return (
    <ModulePageShell headerLeft={<PageTitle />} bodyClassName="h-full min-h-0 p-f13">
      <div className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)_minmax(16rem,21rem)] gap-f13">
        {/* Chat */}
        <section
          className="flex min-h-0 flex-col rounded-frame border border-border bg-surface-1"
          aria-label={t("chat.label")}
        >
          <div className="flex items-center gap-f13 border-b border-border px-f13 py-f8">
            <Tabs value={persona} onValueChange={choosePersona}>
              <TabsList>
                {(["dalil", "marko"] as const).map((p) => (
                  <TabsTrigger key={p} value={p} className="gap-f8">
                    <PersonaHead persona={p} className="h-f21 w-f21" />
                    {t(`persona.${p}.name`)}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            <span className="min-w-0 flex-1 truncate text-xs text-text-muted">
              {t(`persona.${persona}.role`)}
            </span>
            <HelpHint label={t("chat.helpLabel")} align="end">
              {t("chat.help")}
            </HelpHint>
          </div>

          <div ref={listRef} className="min-h-0 flex-1 space-y-f13 overflow-y-auto px-f13 py-f13">
            {turns.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-f13 text-center">
                <PersonaHead persona={persona} className="h-f55 w-f55" />
                <p className="text-sm text-text-muted">{t(`persona.${persona}.hello`)}</p>
              </div>
            ) : (
              turns.map((turn, i) => (
                <TurnBubble
                  key={i}
                  turn={turn}
                  pending={i === turns.length - 1 && pendingId !== null}
                  starting={starting}
                />
              ))
            )}
          </div>

          {/* Screen readers hear each finished line once, not every word as it is written. */}
          <p className="sr-only" aria-live="polite">
            {lastLine(turns)}
          </p>

          <form onSubmit={onSubmit} className="flex items-end gap-f8 border-t border-border p-f8">
            <Textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKeyDown}
              rows={2}
              maxLength={2000}
              placeholder={t(`persona.${persona}.placeholder`)}
              aria-label={t("chat.inputLabel")}
              className="min-h-0 flex-1 resize-none"
            />
            {pendingId ? (
              <Button
                type="button"
                variant="outline"
                size="icon"
                onClick={() => void cancelAnswer(pendingId)}
                aria-label={t("chat.stop")}
                title={t("chat.stop")}
              >
                <Square className="h-f13 w-f13" aria-hidden />
              </Button>
            ) : (
              <Button
                type="submit"
                size="icon"
                disabled={draft.trim() === ""}
                aria-label={t("chat.send")}
                title={t("chat.send")}
              >
                <ArrowUp className="h-f13 w-f13" aria-hidden />
              </Button>
            )}
          </form>
          {warmError ? (
            <p role="alert" className="px-f13 pb-f8 text-xs text-text-danger">
              {warmError}
            </p>
          ) : null}
        </section>

        {/* Context */}
        <aside
          className="flex min-h-0 flex-col gap-f13 overflow-y-auto rounded-frame border border-border bg-surface-1 p-f13"
          aria-label={t("context.label")}
        >
          <div className="flex items-center gap-f8">
            <h2 className="flex-1 text-sm font-semibold text-text-primary">{t("context.title")}</h2>
            <HelpHint label={t("context.helpLabel")} align="end">
              {t("context.help")}
            </HelpHint>
          </div>

          {attached ? (
            <div className="flex items-center gap-f8 rounded-lg border border-border px-f13 py-f8">
              <span className="line-clamp-2 min-w-0 flex-1 break-words text-sm text-text-primary">
                {attached.label || t(`context.kind.${attached.ref.kind}`)}
              </span>
              <Button
                variant="ghost"
                size="iconCompact"
                onClick={() => {
                  setAttached(null);
                  setAsset(null);
                }}
                aria-label={t("context.detach")}
                title={t("context.detach")}
              >
                <X className="h-f13 w-f13" aria-hidden />
              </Button>
            </div>
          ) : (
            <>
              <Tabs
                value={contextKind}
                onValueChange={(v) => setContextKind(v === "equipment" ? "equipment" : "workOrder")}
              >
                <TabsList>
                  <TabsTrigger value="workOrder">{t("context.kind.workOrder")}</TabsTrigger>
                  <TabsTrigger value="equipment">{t("context.kind.equipment")}</TabsTrigger>
                </TabsList>
              </Tabs>
              {contextKind === "workOrder" ? (
                <WoSearch
                  onPick={(wo) =>
                    setAttached({ ref: { kind: "workOrder", id: wo.id }, label: woLabel(wo) })
                  }
                />
              ) : (
                <AssetPicker
                  value={asset}
                  onChange={(a) => {
                    setAsset(a);
                    if (a) {
                      setAttached({
                        ref: { kind: "equipment", id: a.id },
                        label: `${a.asset_code} — ${a.asset_name}`,
                      });
                    }
                  }}
                />
              )}
            </>
          )}

          <p className="mt-auto text-xs text-text-muted">
            {engine === "starting" ? t("engine.starting") : t("context.suggestOnly")}
          </p>
        </aside>
      </div>
    </ModulePageShell>
  );
}

function lastLine(turns: Turn[]): string {
  const last = turns[turns.length - 1];
  if (!last || last.role !== "assistant") return "";
  return last.items?.[last.items.length - 1]?.text ?? "";
}

function PageTitle() {
  const { t } = useTranslation("assistant");
  return (
    <div className="flex items-center gap-f8">
      <AiMark />
      <h1 className="text-lg font-semibold text-text-primary">{t("page.title")}</h1>
    </div>
  );
}

function TurnBubble({
  turn,
  pending,
  starting,
}: {
  turn: Turn;
  pending: boolean;
  starting: boolean;
}) {
  const { t } = useTranslation("assistant");
  if (turn.role === "user") {
    return (
      <div className="flex justify-end">
        <p className="max-w-[80%] whitespace-pre-wrap rounded-frame bg-primary px-f13 py-f8 text-sm text-primary-foreground">
          {turn.content}
        </p>
      </div>
    );
  }
  const cards = turn.cards ?? [];
  const items = turn.items ?? [];
  const waiting = pending && items.length === 0 && !turn.partial;
  let body;
  if (turn.notice === "offTopic" || turn.notice === "forbiddenData") {
    body = <p className="text-sm text-text-primary">{t(`refusal.${turn.notice}`)}</p>;
  } else if (turn.notice === "error") {
    body = <p className="text-sm text-text-danger">{turn.content}</p>;
  } else {
    body = (
      <>
        <PlantCards cards={cards} />
        {waiting ? (
          <p className="text-sm text-text-muted">
            {starting ? t("engine.starting") : t("chat.thinking")}
          </p>
        ) : (
          <div className="rounded-frame border border-border bg-surface-2 px-f13 py-f13">
            <AnswerItems items={items} cards={cards} partial={turn.partial} />
            {!pending && cards.length === 0 && items.length > 0 ? (
              <p className="mt-f8 text-xs text-text-muted">{t("answer.general")}</p>
            ) : null}
          </div>
        )}
      </>
    );
  }
  return (
    <div className="flex items-start gap-f8">
      <PersonaHead persona={turn.persona} className="mt-f3 h-f21 w-f21 shrink-0" />
      <div className="min-w-0 max-w-[92%] flex-1 space-y-f8">
        {body}
        {turn.stopped ? <p className="text-xs text-text-muted">{t("chat.stopped")}</p> : null}
      </div>
    </div>
  );
}
