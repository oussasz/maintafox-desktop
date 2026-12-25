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

describe("a part on the printed sheet", () => {
  it("shows the catalogue code when the line holds no reference of its own", async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "list_wo_parts")
        return [
          {
            id: 1,
            article_id: 4,
            article_ref: null,
            article_label: "GARN-32",
            article_name: "Garniture mécanique",
            quantity_planned: 1,
            consumption_status: "used",
          },
        ];
      return cmd.startsWith("list_") ? [] : null;
    });
    await printWoFiche(order(null), (key) => key);
    const sheet = document.querySelector("iframe")?.contentDocument?.body.textContent ?? "";
    expect(sheet).toContain("GARN-32");
    expect(sheet).toContain("Garniture mécanique");
  });

  it("prints the reference alone when the line holds the code with the name", async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "list_wo_parts")
        return [
          {
            id: 1,
            article_id: 4,
            article_ref: "GARN-32 - Garniture mécanique",
            article_label: "GARN-32 - Garniture mécanique",
            article_name: "Garniture mécanique",
            quantity_planned: 1,
            consumption_status: "used",
          },
        ];
      return cmd.startsWith("list_") ? [] : null;
    });
    await printWoFiche(order(null), (key) => key);
    const sheet = document.querySelector("iframe")?.contentDocument?.body.textContent ?? "";
    expect(sheet).not.toContain("GARN-32 - ");
    expect(sheet.match(/Garniture mécanique/g)).toHaveLength(1);
  });
});

describe("the checks on the printed sheet", () => {
  it("are dated and read oldest first, so that the last one is the result", async () => {
    const check = (id: number, result: string, verified_at: string, counts = true) => ({
      counts,
      id,
      result,
      verified_at,
      return_to_service_confirmed: result === "pass",
      self_verified: false,
      notes: null,
    });
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_wo_analytics_snapshot") {
        return {
          failure_details: [],
          // As the backend lists them: the newest first.
          verifications: [
            check(2, "pass", "2026-12-24T09:00:00Z"),
            check(1, "monitor", "2026-12-23T09:00:00Z", false),
          ],
          labor_cost: 0,
          parts_cost: 0,
          service_cost: 0,
          total_cost: 0,
        };
      }
      return cmd.startsWith("list_") ? [] : null;
    });
    await printWoFiche({ ...order(null), status_code: "closed" } as WorkOrder, (key) => key);
    const sheet = document.querySelector("iframe")?.contentDocument?.body.textContent ?? "";
    expect(sheet.match(/print\.verificationDate/g)).toHaveLength(2);
    // Only the check a reopening voided says so.
    expect(sheet.match(/print\.verificationVoid/g)).toHaveLength(1);
    expect(sheet.indexOf("print.verificationVoid")).toBeLessThan(
      sheet.indexOf("closeout.resultPass"),
    );
    expect(sheet.indexOf("closeout.resultMonitor")).toBeGreaterThan(-1);
    expect(sheet.indexOf("closeout.resultMonitor")).toBeLessThan(
      sheet.indexOf("closeout.resultPass"),
    );
  });
});
