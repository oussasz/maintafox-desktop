import type { AiItem, AiSource, ChatMessage, Persona } from "@/services/ai-service";

/** One bubble of the assistant page. */
export interface Turn {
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

/**
 * What goes back to the assistant with the next question: only answered exchanges. A refusal, an
 * error or an answer stopped before its first line drops the question too. Only the exchanges with
 * the assistant being asked: given the other one's answers, the small model copies them.
 */
export function exchangeHistory(turns: Turn[], persona: Persona): ChatMessage[] {
  return turns
    .filter((x) => x.persona === persona)
    .filter((x, i, own) => {
      // A question goes back only with its answer: a refusal, an error or an answer stopped
      // before its first line drops the whole exchange.
      const answer = x.role === "user" ? own[i + 1] : x;
      return !!answer && !answer.notice && answer.content.trim() !== "" && x.content.trim() !== "";
    })
    .map((x) => ({ role: x.role, content: x.content }));
}

/** What screen readers hear: the last finished line, or the refusal or error, once. */
export function lastLine(turns: Turn[], t: (key: string) => string): string {
  const last = turns[turns.length - 1];
  if (!last || last.role !== "assistant") return "";
  if (last.notice === "offTopic" || last.notice === "forbiddenData") {
    return t(`refusal.${last.notice}`);
  }
  if (last.notice === "error") return last.content;
  return last.items?.[last.items.length - 1]?.text ?? "";
}
