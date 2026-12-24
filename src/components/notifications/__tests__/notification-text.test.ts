import { readFileSync } from "node:fs";

import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";

import {
  formatParam,
  localDayBounds,
  notificationReason,
  notificationText,
  tomorrowMorning,
} from "@/components/notifications/notification-text";
import { shippedPermitTypeNameKey } from "@/components/permits/permit-type-name";
import { P } from "@shared/rbac/permissions.generated";

const t = ((key: string, o?: Record<string, unknown>) =>
  o ? `${key}:${JSON.stringify(o)}` : key) as unknown as TFunction<"notifications">;
const fmt = {
  formatDate: (v: unknown) => `D(${String(v)})`,
  formatDateTime: (v: unknown) => `DT(${String(v)})`,
  formatNumber: (n: number) => `N(${n})`,
};

/** As `usePermitTypeName` with the French texts. */
const typeName = (code: string, storedName: string) => {
  const key = shippedPermitTypeNameKey(code, storedName);
  return key ? `FR(${key})` : storedName;
};

describe("notification text", () => {
  it("says what happened to a change that was not synchronised", () => {
    const title = (message_params: Record<string, unknown> | null) =>
      notificationText(
        { title: "s", body: null, message_key: "sync_conflict", message_params },
        t,
        fmt,
        typeName,
      ).title;
    const params = (entity_type: string, conflict_type: string, source_scope: string) => ({
      entity_type,
      conflict_type,
      source_scope,
    });
    // Two PCs changed the same record, found here or by the server.
    expect(title(params("equipment", "SERVER_CONFLICT", "outbox"))).toContain(
      "messages.sync_conflict.title",
    );
    expect(title(params("site_settings", "CONCURRENT_EDIT", "inbound"))).toContain(
      "messages.sync_conflict.title",
    );
    // The server refused a change of this PC.
    const refused = "site_rule_right_required";
    expect(title(params("site_settings", refused, "outbox"))).toBe("syncKind.ruleRefused.title");
    expect(title(params("site_setting_events", refused, "outbox"))).toBe(
      "syncKind.ruleRefused.title",
    );
    expect(title(params("work_orders", "signature_invalid", "outbox"))).toBe(
      "syncKind.refused.title",
    );
    // Received and applied, to review.
    expect(title(params("work_permits", "PERMIT_ENDED_DURING_WORK", "inbound"))).toBe(
      "syncKind.applied.title",
    );
    // Not sent, a received row not applied, or a notice written before the scope was stored.
    expect(title(params("work_orders", "OUTBOX_DEAD_LETTER", "outbox"))).toBe(
      "syncKind.notApplied.title",
    );
    expect(title(params("site_settings", "SITE_SETTING_UNAUDITED", "inbound"))).toBe(
      "syncKind.notApplied.title",
    );
    expect(title({ entity_type: "site_settings", conflict_type: refused })).toBe(
      "syncKind.notApplied.title",
    );
    expect(title(null)).toBe("syncKind.notApplied.title");
  });

  it("names shipped permit types and keeps any other code as written", () => {
    const text = notificationText(
      {
        title: "stored",
        body: null,
        message_key: "wo_permit_types_added",
        message_params: {
          code: "OT-1",
          permit_types: "hot_work, GRUE_USINE",
          rules: "hot_work",
          previous_permit_types: "loto",
        },
      },
      t,
      fmt,
      typeName,
    );
    expect(text.title).toContain('"permit_types":"FR(types.shipped.hot_work), GRUE_USINE"');
    expect(text.body).toContain('"previous_permit_types":"FR(types.shipped.loto)"');
    // A rule code is not a permit type.
    expect(text.body).toContain('"rules":"hot_work"');
  });

  it("names the permit type in each variant of the rule notices, never blank", () => {
    const of = (message_key: string, message_params: Record<string, unknown>) =>
      notificationText({ title: "s", body: null, message_key, message_params }, t, fmt, typeName)
        .body;
    expect(of("wo_permit_rule_missing_on_arrival", { permit_type: "confined_space" })).toContain(
      '"permit_type":"FR(types.shipped.confined_space)"',
    );
    const changed = of("wo_permit_rule_type_changed", {
      permit_type: "work_at_height",
      previous_permit_type: "?",
    });
    expect(changed).toContain('"permit_type":"FR(types.shipped.work_at_height)"');
    expect(changed).toContain('"previous_permit_type":"?"');
    const other = of("wo_permit_rule_other_on_arrival", {
      permit_type: null,
      received_permit_type: "cold_work",
    });
    expect(other).toContain('"permit_type":"—"');
    expect(other).toContain('"received_permit_type":"FR(types.shipped.cold_work)"');
    // A name the plant wrote.
    expect(of("three_person_received_off", { permit_type: "Permis feu" })).toContain(
      '"permit_type":"Permis feu"',
    );
  });

  it("renders a known message key with formatted parameters", () => {
    const text = notificationText(
      {
        title: "stored",
        body: null,
        message_key: "stock_critical",
        message_params: { code: "ART-1", title: "Bearing", available: 3, reorder_point: 5 },
      },
      t,
      fmt,
      typeName,
    );
    expect(text.title).toBe(
      'messages.stock_critical.title:{"code":"ART-1","title":"Bearing","available":"N(3)","reorder_point":"N(5)"}',
    );
  });

  it("keeps the stored text for unknown or missing keys", () => {
    expect(
      notificationText(
        { title: "Stored", body: "b", message_key: "future_key", message_params: null },
        t,
        fmt,
        typeName,
      ),
    ).toEqual({ title: "Stored", body: "b" });
  });

  it("lists the digest counts with category labels", () => {
    const text = notificationText(
      {
        title: "x",
        body: null,
        message_key: "daily_digest",
        message_params: { date: "2026-10-15", total: 3, counts: { wo_overdue: 2, pm_due: 1 } },
      },
      t,
      fmt,
      typeName,
    );
    expect(text.body).toContain("category.wo_overdue");
    expect(text.body).toContain("N(2)");
  });

  it("formats dates, date-times and missing values", () => {
    expect(formatParam("planned_end", "2026-10-15T10:00:00Z", fmt)).toBe(
      "DT(2026-10-15T10:00:00Z)",
    );
    expect(formatParam("expires_on", "2026-10-15", fmt)).toBe("D(2026-10-15)");
    expect(formatParam("code", null, fmt)).toBe("—");
  });

  it("says when the shortage of a location below zero began", () => {
    const text = notificationText(
      {
        title: "stored",
        body: null,
        message_key: "stock_negative",
        message_params: { code: "A-1", on_hand: -5, opened_at: "2026-10-20T08:00:00Z" },
      },
      t,
      fmt,
      typeName,
    );
    expect(text.body).toContain('"opened_at":"DT(2026-10-20T08:00:00Z)"');
  });

  it("explains permission and escalation reasons", () => {
    expect(notificationReason({ reason_code: "permission", reason_ref: P.INV_MANAGE }, t)).toBe(
      `reason.permission:{"permission":"${P.INV_MANAGE}"}`,
    );
    // The inbox gives the permission's readable name instead of its code.
    expect(
      notificationReason({ reason_code: "permission", reason_ref: P.INV_MANAGE }, t, () => "Stock"),
    ).toBe('reason.permission:{"permission":"Stock"}');
    expect(notificationReason({ reason_code: "escalation", reason_ref: "2:60" }, t)).toBe(
      'reason.escalation:{"level":"2","minutes":"60"}',
    );
    expect(notificationReason({ reason_code: null, reason_ref: null }, t)).toBeNull();
  });

  it("computes local day bounds and tomorrow morning", () => {
    const start = new Date(localDayBounds("2026-10-15", false) as string);
    expect(start.getHours()).toBe(0);
    expect(start.getDate()).toBe(15);
    const end = new Date(localDayBounds("2026-10-15", true) as string);
    expect(end.getHours()).toBe(23);
    expect(localDayBounds("bad", false)).toBeUndefined();
    const m = tomorrowMorning(new Date(2026, 9, 15, 17, 30), 8);
    expect([m.getDate(), m.getHours(), m.getMinutes()]).toEqual([16, 8, 0]);
  });

  describe.each(["fr", "en"] as const)("grant review messages (%s)", (lang) => {
    const messages = (
      JSON.parse(readFileSync(`src/i18n/locale-data/${lang}/notifications.json`, "utf-8")) as {
        messages: Record<string, { title: string; body: string }>;
      }
    ).messages;
    const render = (s: string, p: Record<string, string>) =>
      s.replace(/\{\{(\w+)\}\}/g, (_, k: string) => p[k] ?? `{{${k}}}`);
    const params = {
      people: "A. Martin",
      rights: P.ADM_USERS,
      since: "2026-10-20T08:00:00Z",
      grants: "x",
      count: 2,
    };

    it("shows the date of the removal formatted, and a dash when unknown", () => {
      const dated = notificationText(
        { title: "s", body: null, message_key: "admin_grants_to_review", message_params: params },
        t,
        fmt,
        typeName,
      );
      expect(dated.body).toContain('"since":"DT(2026-10-20T08:00:00Z)"');
      const unknown = notificationText(
        {
          title: "s",
          body: null,
          message_key: "admin_grants_to_review",
          message_params: { ...params, since: null },
        },
        t,
        fmt,
        typeName,
      );
      expect(unknown.body).toContain('"since":"—"');
      expect(render(messages["admin_grants_to_review"]?.body ?? "", { since: "—" })).toContain("—");
    });

    it("has every parameter the backend sends, and none left unfilled", () => {
      const sent = { people: "P", rights: "R", since: "S", grants: "G", count: "2" };
      for (const key of ["admin_grants_to_review", "grants_from_former_authors"]) {
        const m = messages[key];
        if (!m) throw new Error(key);
        expect(m.title.length).toBeGreaterThan(0);
        expect(render(m.title, sent)).not.toMatch(/\{\{/);
        expect(render(m.body, sent)).not.toMatch(/\{\{/);
      }
      const former = notificationText(
        {
          title: "s",
          body: null,
          message_key: "grants_from_former_authors",
          message_params: { grants: "g", count: 3 },
        },
        t,
        fmt,
        typeName,
      );
      expect(former.title).toContain("messages.grants_from_former_authors.title");
      expect(former.body).toContain('"count":"N(3)"');
    });
  });
});
