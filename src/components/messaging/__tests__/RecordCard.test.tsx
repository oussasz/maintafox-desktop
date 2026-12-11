import { describe, expect, it } from "vitest";

import { recordRoute } from "../RecordCard";

describe("recordRoute", () => {
  it("opens work orders and plans through their own query parameter", () => {
    expect(recordRoute("work_orders", 7)).toBe("/work-orders?openWo=7");
    expect(recordRoute("pm_plans", 3)).toBe("/pm?planId=3");
  });

  it("opens a library document at its category with its reference in the search box", () => {
    expect(
      recordRoute("library_documents", 12, { categoryCode: "sops", search: "PR-ELEC 012" }),
    ).toBe("/documentation/sops?q=PR-ELEC%20012");
    expect(recordRoute("library_documents", 12, { categoryCode: "sops" })).toBe(
      "/documentation/sops",
    );
  });

  it("does not guess a library route without its category, nor an unknown kind", () => {
    expect(recordRoute("library_documents", 12)).toBeNull();
    expect(recordRoute("nothing", 1)).toBeNull();
  });
});
