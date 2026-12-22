/**
 * Turns any failure (Tauri IPC reject object, Error, string) into user-facing text.
 *
 * One mapping for the whole app: the global IPC toast (`ipc-invoke.ts`) and inline error
 * states (`ErrorState`) both use it, so the same failure reads the same everywhere.
 *  - title: translated message for the error code or gate code (`errors:appError.*`,
 *    `errors:gateError.*`); the backend text only when no translation exists.
 *  - description: localized validation details, else the backend text without the
 *    "Validation failed:" prefix, when it adds information to the title.
 *  - technical: the backend's own text, for a "Détails techniques" disclosure and the support
 *    log only. A GATE code never appears in the title or description, translated or not.
 *  - a response that fails schema validation (ZodError) gets a plain message; the technical
 *    detail goes to the console, never on screen.
 */
import type { TFunction, TOptions } from "i18next";
import { ZodError } from "zod";

import { i18n } from "@/i18n/config";
import { ACCOUNT_LOCKED, accountLockedErrorText } from "@/lib/account-lockout";
import { displayParams, formatOrgIssuesWithI18n } from "@/lib/format-org-validation-issue";
import { moduleLabelKey } from "@/lib/module-capability";
import { permissionLabel } from "@/lib/permission-labels";
import { STEP_UP_CANCELLED_MESSAGE } from "@/lib/step-up-bridge";
import {
  extractIpcErrorCode,
  extractIpcValidationDetails,
  formatOrgIpcError,
  toErrorMessage,
} from "@/utils/errors";
import { PERMISSION_CATALOG } from "@shared/rbac/permissions.generated";

export interface AppErrorDescription {
  title: string;
  description: string | null;
  code: string | null;
  /** The backend's raw text, shown only inside a "Détails techniques" disclosure. */
  technical: string | null;
}

/** One line for an inline error: the coded reasons when there are some, else the title. */
export function appErrorText(err: unknown): string {
  const { title, description } = describeAppError(err);
  return description ?? title;
}

/**
 * The readable names of the rights a "permission denied" sentence names (the refused right and,
 * when the action needs a second one, the linked right); empty when it names none. Labels only,
 * never the permission code.
 */
function missingRights(message: string): string[] {
  const names = message.match(/[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+/g) ?? [];
  const known = [...new Set(names)].filter((n) => PERMISSION_CATALOG.some((p) => p.name === n));
  // Before the rights' names are loaded the label would be the English catalogue text: the
  // generic reason stands in instead.
  if (!i18n.hasLoadedNamespace("admin")) return [];
  const t = i18n.getFixedT(null, "admin") as TFunction<"admin">;
  return known.map((n) => permissionLabel(t, n));
}

/**
 * Licence states that stop a module whatever the plan includes (in grace only the essential
 * modules run; `entitlements::queries::check_entitlement_capability`).
 */
const LICENCE_NOT_IN_FORCE_STATES = new Set(["suspended", "revoked", "expired", "grace"]);

/**
 * A refusal because the licence does not allow the module now (`LICENCE_MODULE_OFF:module=…,
 * state=…`, `entitlements::queries::enforce_capability_for_permission`): it says so, naming the
 * module, instead of a bare "permission refused" an administrator cannot act on.
 */
function licenceModuleOff(message: string): { title: string; description: string } | null {
  const match = message.match(/LICENCE_MODULE_OFF:module=([a-z_.]+),state=([a-z_]+)/);
  if (!match) return null;
  const [, moduleKey = "", state = ""] = match;
  const labelKey = moduleLabelKey(moduleKey);
  const module = labelKey
    ? String(i18n.t(`shell:${labelKey}` as never))
    : String(i18n.t("errors:licence.moduleUnknown"));
  const notInForce = LICENCE_NOT_IN_FORCE_STATES.has(state);
  return {
    title: String(
      i18n.t(notInForce ? "errors:licence.notInForceTitle" : "errors:licence.moduleOffTitle"),
    ),
    description: String(
      i18n.t(notInForce ? "errors:licence.licenceNotInForce" : "errors:licence.moduleOff", {
        module,
      }),
    ),
  };
}

export function describeAppError(err: unknown): AppErrorDescription {
  if (err instanceof ZodError) {
    console.error("[describeAppError] response did not match its schema", err.issues);
    return {
      title: String(i18n.t("errors:generic.invalidData")),
      description: String(i18n.t("errors:generic.contactSupport")),
      code: "INVALID_RESPONSE",
      technical: null,
    };
  }
  const code = extractIpcErrorCode(err);
  const rawMsg = toErrorMessage(err);
  if (rawMsg === STEP_UP_CANCELLED_MESSAGE) {
    return {
      title: String(i18n.t("auth:stepUp.cancelled")),
      description: null,
      code: "STEP_UP_CANCELLED",
      technical: null,
    };
  }

  // The account lockout: one sentence with its end in local time (`account-lockout.ts`), the
  // same on every screen; the server's English sentence only in "Détails techniques".
  if (code === ACCOUNT_LOCKED) {
    return {
      title: accountLockedErrorText(err),
      description: null,
      code,
      technical: rawMsg.trim() || null,
    };
  }

  // A refused right: the translated refusal, never the server's own (English, technical) text.
  // The server's sentence names the missing right ("Permission requise : ot.close"); it is shown
  // by its readable name (`permission-labels.ts`), the generic reason when no right can be read.
  if (code === "PERMISSION_DENIED") {
    const licence = licenceModuleOff(rawMsg);
    if (licence) {
      return { ...licence, code, technical: null };
    }
    const rights = missingRights(rawMsg);
    // "Permission requise : a, b, ou c" lists alternatives: any one of them is enough.
    const anyOf = /\s(?:ou|or)\s/i.test(rawMsg);
    const quoted = rights.map((r) => String(i18n.t("errors:generic.rightQuoted", { right: r })));
    return {
      title: String(i18n.t("errors:appError.PERMISSION_DENIED")),
      description:
        rights.length === 1
          ? String(i18n.t("errors:generic.rightRequired", { right: rights[0] }))
          : rights.length > 1
            ? String(
                i18n.t(
                  anyOf ? "errors:generic.anyRightRequired" : "errors:generic.rightsRequired",
                  {
                    right: quoted.join(", "),
                  },
                ),
              )
            : String(i18n.t("errors:generic.forbidden")),
      code,
      // A refusal is not a technical error: no "Détails techniques" (the server's English text
      // names a permission code and would only repeat the sentence above).
      technical: null,
    };
  }

  const i18nKey = code ? `errors:appError.${code}` : "";
  const gateCodeMatch = rawMsg.match(/(GATE_[A-Z0-9_]+)(?::[A-Za-z0-9_=,\-./]+)?/);
  const gateCode = gateCodeMatch?.[1] ?? "";
  const gateI18nKey = gateCode ? `errors:gateError.${gateCode}` : "";
  const fallback = rawMsg.replace(/^Validation failed:\s*/i, "").trim();
  // An untranslated GATE code never reaches the user: the generic text of the error code
  // stands in and the raw text goes to the technical disclosure.
  const codeTitle = i18nKey && i18n.exists(i18nKey) ? String(i18n.t(i18nKey)) : "";
  const details = extractIpcValidationDetails(err);
  // The parameters the backend sent with the GATE code fill its text ("de {{from}} à {{to}}").
  const gateParams = displayParams(gateCode, details.find((d) => d.code === gateCode)?.params);
  const title =
    gateI18nKey && i18n.exists(gateI18nKey)
      ? String(i18n.t(gateI18nKey, gateParams as TOptions))
      : gateCode
        ? codeTitle || String(i18n.t("errors:generic.unexpected"))
        : codeTitle || fallback || String(i18n.t("errors:generic.unexpected"));

  const coded = details.filter((d) => d.code);
  let description: string | null = null;
  if (coded.length > 0) {
    description = formatOrgIssuesWithI18n(coded);
  } else if (gateCode) {
    description = null;
  } else if (details.length > 0) {
    description = details.map((d) => d.message).join("; ");
  } else if (title !== fallback && fallback) {
    description = formatOrgIpcError(err);
  }
  if (description && description === title) description = null;

  const technical = fallback && fallback !== title && fallback !== description ? fallback : null;
  return { title, description, code, technical };
}

/**
 * The translated text of the GATE code found in a backend sentence; the generic text when the
 * code has no translation (a GATE code never reaches the user); null when there is no GATE code.
 */
function gateText(message: string, params?: Record<string, string> | null): string | null {
  const code = message.match(/(GATE_[A-Z0-9_]+)(?::[A-Za-z0-9_=,\-./]+)?/)?.[1];
  if (!code) return null;
  const key = `errors:gateError.${code}`;
  return i18n.exists(key)
    ? String(i18n.t(key, displayParams(code, params) as TOptions))
    : String(i18n.t("errors:generic.unexpected"));
}

/** The `key=value` parameters a backend sentence carries after its GATE code (`GATE_X:a=1,b=2`). */
function gateSentenceParams(rest: string): Record<string, string> {
  const params: Record<string, string> = {};
  const afterColon = rest.startsWith(":") ? rest.slice(1) : "";
  const segment = afterColon.split(/[:\s]/)[0] ?? "";
  if (!segment.includes("=")) return params;
  for (const pair of segment.split(",")) {
    const eq = pair.indexOf("=");
    if (eq > 0) params[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  return params;
}

/**
 * The text of a backend sentence that carries a GATE code (`GATE_X:k=v: sentence`), in the user's
 * language, for the screens that print backend strings as they are (import problem lists). The
 * parameters after the code fill the text, as for a refusal. Text before the code is kept; a
 * sentence without a GATE code is returned as it is; a code with no translation gives the generic
 * text, never the code.
 */
export function gateSentenceText(sentence: string): string {
  // Several refusals joined with a space (`errs.join(" ")`) are said one by one.
  const parts = sentence.split(/\s+(?=GATE_[A-Z0-9_]+)/);
  if (parts.length > 1) return parts.map(gateSentenceText).join(" ");
  const match = sentence.match(/GATE_[A-Z0-9_]+(?::[A-Za-z0-9_=,\-./]+)?/);
  if (!match || match.index === undefined) return sentence;
  const code = /^GATE_[A-Z0-9_]+/.exec(match[0])?.[0] ?? "";
  const params = gateSentenceParams(match[0].slice(code.length));
  const text = gateText(code, params) ?? sentence;
  const prefix = sentence.slice(0, match.index).trim();
  return prefix ? `${prefix} ${text}` : text;
}

/** One reason of a refusal: its translated line, and the code of the rule when it has one. */
export interface RefusalReason {
  code: string | null;
  text: string;
}

/**
 * Every reason of a refusal as its own translated line (a close-out refusal lists several rules).
 * Each detail is translated by its code, or by the GATE code its sentence starts with; a detail
 * with neither keeps the backend sentence until its rule gets a code. A refusal with no details
 * is one line, as `appErrorReason`.
 */
export function appErrorReasons(err: unknown): RefusalReason[] {
  const details = extractIpcValidationDetails(err);
  if (details.length === 0) return [{ code: null, text: appErrorReason(err) }];
  const reasons = details.map((d) => ({
    code: d.code || (/GATE_[A-Z0-9_]+/.exec(d.message)?.[0] ?? null),
    text: d.code
      ? formatOrgIssuesWithI18n([d])
      : (gateText(d.message, d.params) ?? d.message.replace(/^Validation failed:\s*/i, "")),
  }));
  return reasons.filter((r) => r.text.trim() !== "");
}

/** The lines of `appErrorReasons`, for the screens that only print them. */
export function appErrorLines(err: unknown): string[] {
  return appErrorReasons(err).map((r) => r.text);
}

/**
 * One line saying why an action was refused: the translated rule (coded validation details)
 * when the backend gave one, otherwise the title. For inline messages and screen-reader
 * announcements, where a generic "Validation failed." alone would hide the reason.
 */
export function appErrorReason(err: unknown): string {
  const described = describeAppError(err);
  return described.code === "VALIDATION_FAILED" && described.description
    ? described.description
    : described.title;
}
