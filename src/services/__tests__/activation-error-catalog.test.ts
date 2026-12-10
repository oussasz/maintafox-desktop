import { describe, expect, it } from "vitest";

import enAuth from "@/i18n/en/auth.json";
import frAuth from "@/i18n/fr/auth.json";
import { toUserFacingActivationError } from "@/services/product-license-service";

type Cat = { activation: { errors: Record<string, { title?: string; message?: string }> } };

/** Every refusal the activation screen can show has its French and English text in the catalog. */
describe("activation errors are translated", () => {
  const cases: [string, Record<string, unknown>][] = [
    ["tenant init", { code: "tenant_init_failed" }],
    ["404 without code", { status: 404 }],
    ["revoked", { code: "activation_revoked" }],
    ["tenant inactive", { code: "tenant_inactive" }],
    ["license revoked", { code: "license_revoked" }],
    ["license expired", { code: "license_expired" }],
    ["slot limit", { code: "slot_limit_reached" }],
    ["force update", { code: "force_update_required" }],
    ["claim not saved", { code: "VALIDATION_FAILED" }],
    ["server 503", { status: 503 }],
    ["network", {}],
    ["other 400", { status: 400 }],
  ];

  it.each(cases)("%s", (_name, fields) => {
    const err = Object.assign(new Error("x"), fields);
    const e = toUserFacingActivationError(err);
    const key = e.catalogKey ?? e.referenceCode;
    for (const cat of [frAuth, enAuth] as Cat[]) {
      expect(cat.activation.errors[key]?.title, `${key} title`).toBeTruthy();
      expect(cat.activation.errors[key]?.message, `${key} message`).toBeTruthy();
    }
  });
});
