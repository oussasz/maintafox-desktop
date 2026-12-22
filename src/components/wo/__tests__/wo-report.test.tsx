// The report written at mechanical completion is shown on the PC order and on the printed sheet.

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { printWoFiche } from "@/components/wo/WoPrintFiche";
import { WoReportSection } from "@/components/wo/WoReportSection";
import { mockInvoke } from "@/test/mocks/tauri";
import type { WorkOrder } from "@shared/ipc-types";

const REPORT = "Roulement remplacé, vibration à surveiller.";

const order = (conclusion: string | null) =>
  ({
    id: 9,
    code: "OT-1",
    title: "Ventilateur",
    status_code: "completed",
    created_at: "2026-12-22T14:00:00Z",
    conclusion,
  }) as unknown as WorkOrder;

async function printed(conclusion: string | null): Promise<string> {
  mockInvoke.mockImplementation(async (cmd: string) => (cmd.startsWith("list_") ? [] : null));
  await printWoFiche(order(conclusion), (key) => key);
  return document.querySelector("iframe")?.contentDocument?.body.innerHTML ?? "";
}

afterEach(() => {
  cleanup();
  document.querySelectorAll("iframe").forEach((frame) => frame.remove());
  mockInvoke.mockReset();
});

describe("the completion report on the PC order", () => {
  it("is shown when one was written", () => {
    render(<WoReportSection report={REPORT} />);
    expect(screen.getByText(REPORT)).toBeInTheDocument();
    expect(screen.getByRole("heading")).toBeInTheDocument();
  });

  it("takes no room when nothing was written", () => {
    const { container } = render(<WoReportSection report="  " />);
    expect(container).toBeEmptyDOMElement();
  });

  it("is printed on the work order sheet, escaped", async () => {
    const sheet = await printed(`${REPORT} <b>x</b>`);
    expect(sheet).toContain("completion.report");
    expect(sheet).toContain(`${REPORT} &lt;b&gt;x&lt;/b&gt;`);
  });

  it("adds no empty part to the sheet", async () => {
    expect(await printed(null)).not.toContain("completion.report");
  });
});
