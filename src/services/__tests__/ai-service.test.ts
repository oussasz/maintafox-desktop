/**
 * ai-service.test.ts — local AI assistants (ADR-006), IPC boundary.
 * The @tauri-apps/api/core invoke + Channel mocks are set up globally in src/test/setup.ts.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import { aiRailState } from "@/components/ai/ai-rail";
import { mockInvoke } from "@/test/mocks/tauri";

import {
  type AiStatus,
  AiStatusSchema,
  askAssistant,
  downloadModel,
  getAiStatus,
} from "../ai-service";

const STATUS: AiStatus = {
  supported: true,
  totalRamGb: 15.5,
  availableRamGb: 7.2,
  engineBundled: true,
  recommendedModelId: "standard",
  installedModelId: null,
  enabled: true,
  ready: false,
  engine: "off",
  transferRunning: false,
  models: [
    {
      id: "standard",
      label: "Maintafox IA Standard",
      sizeBytes: 3032091584,
      minTotalRamGb: 12,
      needFreeRamGb: 4.5,
      contextTokens: 8192,
      installed: false,
      partialBytes: 0,
    },
  ],
};

function channelOf(command: string, key: string): { onmessage: (raw: unknown) => void } {
  const call = mockInvoke.mock.calls.find(([cmd]) => cmd === command);
  const args = call?.[1] as Record<string, { onmessage: (raw: unknown) => void }> | undefined;
  const channel = args?.[key];
  if (!channel) throw new Error(`no ${key} channel passed to ${command}`);
  return channel;
}

beforeEach(() => {
  mockInvoke.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("ai-service", () => {
  it("reads the status with its schema", async () => {
    mockInvoke.mockResolvedValueOnce(STATUS);
    await expect(getAiStatus()).resolves.toEqual(STATUS);
    expect(mockInvoke).toHaveBeenCalledWith("ai_status", undefined);
    expect(AiStatusSchema.safeParse({ ...STATUS, engine: "exploded" }).success).toBe(false);
  });

  it("downloads with a camelCase model id and a validated progress channel", async () => {
    mockInvoke.mockResolvedValueOnce({ ...STATUS, installedModelId: "standard" });
    const events: unknown[] = [];
    await downloadModel("standard", (e) => events.push(e));
    const call = mockInvoke.mock.calls.find(([cmd]) => cmd === "ai_download_model");
    expect(call?.[1]).toMatchObject({ modelId: "standard" });
    const channel = channelOf("ai_download_model", "onProgress");
    channel.onmessage({ kind: "progress", received: 10, total: 100 });
    channel.onmessage({ kind: "bogus" });
    channel.onmessage({ kind: "done" });
    expect(events).toEqual([{ kind: "progress", received: 10, total: 100 }, { kind: "done" }]);
  });

  it("asks with the request object and streams cards and typed lines", async () => {
    const card = {
      key: "S1",
      kind: "workOrder",
      id: 7,
      label: "OT-0007 — Pompe",
      fields: [{ key: "status", value: "En cours" }],
      primary: true,
    };
    mockInvoke.mockResolvedValueOnce({
      gate: "maintenance",
      answer: "ETAPE: Consigner\n",
      items: [{ kind: "step", text: "Consigner", sources: ["S1"] }],
      cards: [card],
      cancelled: false,
    });
    const seen: string[] = [];
    const outcome = await askAssistant(
      {
        requestId: "r1",
        persona: "dalil",
        messages: [{ role: "user", content: "la pompe vibre" }],
        context: { kind: "workOrder", id: 7 },
      },
      (e) => {
        if (e.kind === "item") seen.push(`${e.item.kind}:${e.item.text}`);
        if (e.kind === "partial") seen.push(`…${e.text}`);
        if (e.kind === "cards") seen.push(`cards:${e.cards.length}`);
      },
    );
    const call = mockInvoke.mock.calls.find(([cmd]) => cmd === "ai_chat");
    expect(call?.[1]).toMatchObject({
      request: { requestId: "r1", persona: "dalil", context: { kind: "workOrder", id: 7 } },
    });
    const channel = channelOf("ai_chat", "onEvent");
    channel.onmessage({ kind: "cards", cards: [card] });
    channel.onmessage({ kind: "partial", text: "Consi" });
    channel.onmessage({ kind: "item", item: { kind: "step", text: "Consigner", sources: ["S1"] } });
    channel.onmessage({ kind: "token", text: "old event" });
    expect(seen).toEqual(["cards:1", "…Consi", "step:Consigner"]);
    expect(outcome.cards[0]?.fields[0]).toEqual({ key: "status", value: "En cours" });
    expect(outcome.items[0]?.sources).toEqual(["S1"]);
  });
});

describe("aiRailState", () => {
  it("is hidden while nothing is known or installed for a user", () => {
    expect(aiRailState(null, "off", true, false).visible).toBe(false);
    expect(aiRailState(STATUS, "off", true, false).visible).toBe(false);
  });

  it("is greyed for a person who may install it", () => {
    expect(aiRailState(STATUS, "off", true, true)).toMatchObject({ visible: true, greyed: true });
    expect(aiRailState({ ...STATUS, supported: false }, "off", true, true).visible).toBe(false);
  });

  it("opens once ready and is marked only while working", () => {
    const ready = { ...STATUS, installedModelId: "standard", ready: true };
    expect(aiRailState(ready, "off", true, false)).toMatchObject({ visible: true, working: false });
    expect(aiRailState(ready, "ready", true, false).working).toBe(false);
    expect(aiRailState(ready, "busy", true, false)).toMatchObject({ visible: true, working: true });
    expect(aiRailState(ready, "ready", false, false).visible).toBe(false);
  });
});
