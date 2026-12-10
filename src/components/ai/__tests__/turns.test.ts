import { describe, expect, it } from "vitest";

import { exchangeHistory, lastLine, type Turn } from "../turns";

const q = (content: string): Turn => ({ role: "user", content, persona: "dalil" });
const a = (content: string, extra: Partial<Turn> = {}): Turn => ({
  role: "assistant",
  content,
  persona: "dalil",
  ...extra,
});
const t = (key: string) => `tr:${key}`;

describe("exchangeHistory", () => {
  it("keeps only answered exchanges", () => {
    const turns = [
      q("salaire de Karim ?"),
      a("", { notice: "forbiddenData" }),
      q("pompe P3 ?"),
      a("", { notice: "error" }),
      q("arrêté tout de suite"),
      a("", { stopped: true }),
      q("joint qui fuit ?"),
      a("RESUME: Remplacer le joint."),
    ];
    expect(exchangeHistory(turns)).toEqual([
      { role: "user", content: "joint qui fuit ?" },
      { role: "assistant", content: "RESUME: Remplacer le joint." },
    ]);
  });

  it("keeps a stopped answer that already wrote lines", () => {
    const turns = [q("joint ?"), a("RESUME: Couper l'alimentation.", { stopped: true })];
    expect(exchangeHistory(turns)).toHaveLength(2);
  });
});

describe("lastLine", () => {
  it("announces the refusal, the error, or the last finished line", () => {
    expect(lastLine([q("x"), a("", { notice: "offTopic" })], t)).toBe("tr:refusal.offTopic");
    expect(lastLine([q("x"), a("Le moteur n'a pas répondu", { notice: "error" })], t)).toBe(
      "Le moteur n'a pas répondu",
    );
    expect(
      lastLine([q("x"), a("", { items: [{ kind: "summary", text: "Fin.", sources: [] }] })], t),
    ).toBe("Fin.");
    expect(lastLine([q("x")], t)).toBe("");
  });
});
