import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { i18n } from "@/i18n/config";
import {
  appErrorLines,
  appErrorReason,
  appErrorReasons,
  describeAppError,
  gateSentenceText,
} from "@/lib/app-error";
import { formatDate } from "@/utils/formatters";
import { P } from "@shared/rbac/permissions.generated";

describe("describeAppError", () => {
  it("shows a plain message, not the raw schema dump, when a response has an unexpected format", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = z
      .object({ shift: z.enum(["morning", "afternoon", "night", "full_day"]).nullable() })
      .safeParse({ shift: "jour" });
    if (result.success) throw new Error("expected a schema failure");

    const described = describeAppError(result.error);

    expect(described.code).toBe("INVALID_RESPONSE");
    expect(described.title).toBe(String(i18n.t("errors:generic.invalidData")));
    expect(described.title).not.toBe("errors:generic.invalidData");
    for (const text of [described.title, described.description ?? ""]) {
      expect(text).not.toContain("invalid_enum_value");
      expect(text).not.toContain("jour");
      expect(text).not.toContain("[{");
    }
    // The technical detail is kept for diagnosis, in the console only.
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });
});

describe("appErrorReason", () => {
  it("gives the coded rule rather than a generic validation title", () => {
    const err = {
      code: "VALIDATION_FAILED",
      message: "Validation failed: Two-person rule",
      details: [{ code: "PERMIT_TWO_PERSON_VERIFY", message: "Two-person rule", params: {} }],
    };
    const reason = appErrorReason(err);
    expect(reason).not.toBe(describeAppError(err).title);
    expect(reason.length).toBeGreaterThan(0);
  });

  it("names the frozen week when a reassignment would move the job into it", async () => {
    await i18n.loadNamespaces("training");
    const err = {
      code: "VALIDATION_FAILED",
      message: "Validation failed: The week of 2026-05-04 is frozen",
      details: [
        {
          code: "PLANNING_WEEK_FROZEN",
          message: "The week of 2026-05-04 is frozen",
          params: { week_start: "2026-05-04" },
        },
      ],
    };
    const reason = appErrorReason(err);
    expect(reason).not.toBe(describeAppError(err).title);
    expect(reason).not.toContain("PLANNING_WEEK_FROZEN");
    // Walk 6: the toast read "2027-01-03"; the day is written as the reader writes dates.
    const day = formatDate("2026-05-04", (i18n.resolvedLanguage ?? "").split("-")[0] ?? "");
    expect(day).not.toBe("2026-05-04");
    expect(reason).toBe(
      String(i18n.t("training:errors.PLANNING_WEEK_FROZEN", { week_start: day })),
    );
  });

  it("translates a refusal sent as a bare rule code instead of showing the code", async () => {
    await i18n.loadNamespaces("reliability");
    const err = {
      code: "VALIDATION_FAILED",
      message: "Validation failed: DECISION_SELF_APPROVAL",
      details: [{ message: "DECISION_SELF_APPROVAL" }],
    };
    const reason = appErrorReason(err);
    expect(reason).toBe(String(i18n.t("reliability:errors.DECISION_SELF_APPROVAL")));
    expect(reason).not.toContain("DECISION_SELF_APPROVAL");
  });

  it("keeps a plain sentence as it is (not mistaken for a code)", () => {
    const err = {
      code: "VALIDATION_FAILED",
      message: "Validation failed: Title is required",
      details: [{ message: "Title is required" }],
    };
    expect(appErrorReason(err)).toBe("Title is required");
  });

  it("falls back to the title for other failures", () => {
    const err = { code: "DATABASE_ERROR", message: "disk I/O error" };
    expect(appErrorReason(err)).toBe(describeAppError(err).title);
  });
});

describe("one path for every refusal", () => {
  it("translates a coded refusal on a cold start, with no screen having opened its module", async () => {
    const { initI18n, issueNamespacesReady } = await import("@/i18n");
    initI18n();
    await i18n.changeLanguage("fr");
    await issueNamespacesReady();
    // Planning/Work-order refusals are texts of the training namespace, never opened here.
    const err = {
      code: "VALIDATION_FAILED",
      message: "Validation failed: PLANNING_WEEK_FROZEN",
      details: [{ code: "PLANNING_WEEK_FROZEN", message: "The week is frozen", params: {} }],
    };
    const reason = appErrorReason(err);
    expect(reason).not.toContain("frozen");
    expect(reason).not.toContain("PLANNING_WEEK_FROZEN");
    expect(reason).toBe(String(i18n.t("training:errors.PLANNING_WEEK_FROZEN")));
  });

  it("never shows a GATE code, and keeps the raw text for the technical disclosure", async () => {
    await i18n.changeLanguage("fr");
    const err = {
      code: "VALIDATION_FAILED",
      message: "Validation failed: GATE_SOMETHING_NEW: internal sentence in English",
    };
    const described = describeAppError(err);
    expect(described.title).toBe(String(i18n.t("errors:appError.VALIDATION_FAILED")));
    expect(described.title).not.toContain("GATE_");
    expect(described.description ?? "").not.toContain("GATE_");
    expect(described.technical).toContain("GATE_SOMETHING_NEW");
  });

  it("shows a translated gate code in French", async () => {
    await i18n.changeLanguage("fr");
    const described = describeAppError({
      code: "VALIDATION_FAILED",
      message: "Validation failed: GATE_SLA_RULE_NEEDS_SCOPE: règle SLA sans portée",
    });
    expect(described.title).toBe(String(i18n.t("errors:gateError.GATE_SLA_RULE_NEEDS_SCOPE")));
    expect(described.title).not.toContain("GATE_");
  });
});

describe("appErrorLines", () => {
  it("gives each reason of a refusal as its own translated line", async () => {
    await i18n.changeLanguage("fr");
    const err = {
      code: "VALIDATION_FAILED",
      message: "Validation failed: two reasons",
      details: [
        {
          message:
            "GATE_CLOSEOUT_FMECA_PARTS_OVERRIDE_REASON_REQUIRED:min_len=10 (reason required)",
        },
        { code: "PLANNING_WEEK_FROZEN", message: "The week is frozen" },
      ],
    };
    const lines = appErrorLines(err);
    expect(lines).toEqual([
      String(i18n.t("errors:gateError.GATE_CLOSEOUT_FMECA_PARTS_OVERRIDE_REASON_REQUIRED")),
      String(i18n.t("training:errors.PLANNING_WEEK_FROZEN")),
    ]);
    for (const line of lines) expect(line).not.toContain("GATE_");
    expect(appErrorReasons(err).map((r) => r.code)).toEqual([
      "GATE_CLOSEOUT_FMECA_PARTS_OVERRIDE_REASON_REQUIRED",
      "PLANNING_WEEK_FROZEN",
    ]);
  });

  it("is one line when the refusal has no details", async () => {
    await i18n.changeLanguage("fr");
    expect(appErrorLines({ code: "PERMISSION_DENIED", message: "Permission denied" })).toEqual([
      String(i18n.t("errors:appError.PERMISSION_DENIED")),
    ]);
  });

  it("never shows a GATE code, even one with no translation", async () => {
    await i18n.changeLanguage("fr");
    const lines = appErrorLines({
      code: "VALIDATION_FAILED",
      message: "Validation failed: x",
      details: [{ message: "GATE_NOT_YET_TRANSLATED:min_len=3 (reason)" }],
    });
    expect(lines).toEqual([String(i18n.t("errors:generic.unexpected"))]);
  });

  it("keeps the backend sentence of an uncoded detail (prefix removed) and drops empty ones", async () => {
    await i18n.changeLanguage("fr");
    const lines = appErrorLines({
      code: "VALIDATION_FAILED",
      message: "Validation failed: a; b",
      details: [{ message: "Validation failed: Notes obligatoires" }, { message: "   " }],
    });
    expect(lines).toEqual(["Notes obligatoires"]);
  });
});

describe("details that carry their own code and parameters", () => {
  it("translates a GATE detail from its code and fills its parameters", async () => {
    await i18n.changeLanguage("fr");
    const lines = appErrorLines({
      code: "VALIDATION_FAILED",
      message: "Validation failed: GATE_CLOSEOUT_FMECA_PARTS_OVERRIDE_REASON_REQUIRED:min_len=10",
      details: [
        {
          code: "GATE_CLOSEOUT_FMECA_PARTS_OVERRIDE_REASON_REQUIRED",
          params: { min_len: "10" },
          message: "GATE_CLOSEOUT_FMECA_PARTS_OVERRIDE_REASON_REQUIRED:min_len=10",
        },
      ],
    });
    expect(lines).toEqual([
      String(i18n.t("errors:gateError.GATE_CLOSEOUT_FMECA_PARTS_OVERRIDE_REASON_REQUIRED")),
    ]);
  });

  it("never shows the code of a GATE detail that has no text", async () => {
    await i18n.changeLanguage("fr");
    const lines = appErrorLines({
      code: "VALIDATION_FAILED",
      message: "Validation failed: GATE_NO_TEXT_YET: sentence",
      details: [{ code: "GATE_NO_TEXT_YET", params: {}, message: "GATE_NO_TEXT_YET: sentence" }],
    });
    expect(lines).toEqual([String(i18n.t("errors:generic.unexpected"))]);
  });
});

describe("a GATE refusal's title uses the parameters the backend sent", () => {
  it("fills the from and to of a status change", async () => {
    await i18n.changeLanguage("fr");
    const described = describeAppError({
      code: "VALIDATION_FAILED",
      message: "Validation failed: GATE_FIN_VERSION_TRANSITION:from=draft,to=closed: Invalid",
      details: [
        {
          code: "GATE_FIN_VERSION_TRANSITION",
          params: { from: "draft", to: "closed" },
          message: "GATE_FIN_VERSION_TRANSITION:from=draft,to=closed: Invalid",
        },
      ],
    });
    expect(described.title).toContain("Brouillon");
    expect(described.title).toContain("Clôturée");
    expect(described.title).not.toContain("{{");
  });
});

describe("describeAppError (module outside the licence)", () => {
  const off = (state: string) => ({
    code: "PERMISSION_DENIED",
    message: `Permission denied: LICENCE_MODULE_OFF:module=training,state=${state}: Entitlement capability blocked: training (x)`,
  });

  it("names the module and says it is not in the licence, not a bare refusal", async () => {
    await i18n.changeLanguage("fr");
    const d = describeAppError(off("active"));
    expect(d.title).toBe("Module non inclus dans votre licence");
    expect(d.description).toContain("« Habilitations »");
    expect(d.title).not.toBe(String(i18n.t("errors:appError.PERMISSION_DENIED")));
    expect(d.technical).toBeNull();
  });

  it("says the licence is not in force when it is suspended or expired", async () => {
    await i18n.changeLanguage("fr");
    for (const state of ["suspended", "expired", "revoked"]) {
      expect(describeAppError(off(state)).title).toBe("Licence pas en vigueur");
    }
  });
});

describe("describeAppError (refused right)", () => {
  const refused = {
    code: "PERMISSION_DENIED",
    message: `Permission denied: Permission requise : ${P.OT_CLOSE}`,
  };

  it("names the missing right in the user's language", async () => {
    await i18n.changeLanguage("fr");
    await i18n.loadNamespaces("admin");
    expect(describeAppError(refused).description).toBe(
      "Droit manquant : « Clôturer les ordres de travail ». Demandez à votre administrateur de l'ajouter à votre rôle.",
    );
    await i18n.changeLanguage("en");
    expect(describeAppError(refused).description).toBe(
      'Missing right: "Close work orders". Ask your administrator to add it to your role.',
    );
  });

  it("shows no technical details and no permission code for a refusal", async () => {
    await i18n.changeLanguage("fr");
    await i18n.loadNamespaces("admin");
    const d = describeAppError(refused);
    expect(d.technical).toBeNull();
    expect(`${d.title} ${d.description}`).not.toContain(P.OT_CLOSE);
  });

  it("names the linked right too when the sentence names two rights", async () => {
    await i18n.changeLanguage("fr");
    await i18n.loadNamespaces("admin");
    const d = describeAppError({
      code: "PERMISSION_DENIED",
      message: `Permission denied: Permission requise : ${P.OT_CLOSE} ${P.OT_VIEW}`,
    });
    expect(d.description).toContain("Droits manquants");
    expect(d.description).toContain("« Clôturer les ordres de travail »");
    expect(d.description).not.toContain(P.OT_VIEW);
  });

  it("says one of the rights is enough when the server lists alternatives", async () => {
    await i18n.changeLanguage("fr");
    await i18n.loadNamespaces("admin");
    const d = describeAppError({
      code: "PERMISSION_DENIED",
      message: `Permission denied: Permission requise : ${P.OT_CLOSE}, ou ${P.OT_VIEW}`,
    });
    expect(d.description).toContain("Il faut l'un de ces droits");
    expect(d.description).not.toContain("Droits manquants");
  });

  it("gives the generic reason when the sentence names no known right", async () => {
    await i18n.changeLanguage("en");
    const described = describeAppError({
      code: "PERMISSION_DENIED",
      message: "Permission denied: action 'x' on resource 'y'",
    });
    expect(described.description).toBe(String(i18n.t("errors:generic.forbidden")));
  });
});

describe("gateSentenceText", () => {
  it("says a GATE-coded sentence in the app language and fills its parameters", async () => {
    await i18n.changeLanguage("en");
    expect(
      gateSentenceText(
        "GATE_ADMIN_PERMISSION_UNKNOWN:permission=cst.x: Permission 'cst.x' does not exist",
      ),
    ).toBe(
      'Unknown permission: "cst.x" is not in the permission catalogue. Remove it or choose a permission from the list.',
    );
    await i18n.changeLanguage("fr");
    expect(gateSentenceText("GATE_UNIT_BASE_REQUIRED: l'unité doit nommer sa base.")).toBe(
      String(i18n.t("errors:gateError.GATE_UNIT_BASE_REQUIRED")),
    );
  });

  it("keeps the text before the code and returns a sentence without a code as it is", async () => {
    await i18n.changeLanguage("en");
    expect(gateSentenceText("Row 3: GATE_WO_READY_EQUIPMENT_ASSIGNED: x")).toBe(
      `Row 3: ${String(i18n.t("errors:gateError.GATE_WO_READY_EQUIPMENT_ASSIGNED"))}`,
    );
    expect(gateSentenceText("Role already exists")).toBe("Role already exists");
  });

  it("says every refusal of a joined list", async () => {
    await i18n.changeLanguage("en");
    const text = gateSentenceText("GATE_UNIT_BASE_REQUIRED: a. GATE_UNIT_IMPORT_REVIEW_FLAG: b.");
    expect(text).not.toContain("GATE_");
    expect(text).toContain(String(i18n.t("errors:gateError.GATE_UNIT_BASE_REQUIRED")));
    expect(text).toContain(String(i18n.t("errors:gateError.GATE_UNIT_IMPORT_REVIEW_FLAG")));
  });

  it("never shows a code that has no translation", async () => {
    await i18n.changeLanguage("en");
    const text = gateSentenceText("GATE_NO_SUCH_CODE_ANYWHERE:a=1: whatever");
    expect(text).toBe(String(i18n.t("errors:generic.unexpected")));
    expect(text).not.toContain("GATE_");
  });
});
