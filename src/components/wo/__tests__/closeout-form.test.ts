/**
 * What a close-out save sends: "cause non déterminée" leaves the cause and the mechanism empty
 * and keeps the observed failure mode and effect (ISO 14224), so the failure still counts in the
 * analyses by failure mode.
 */
import { describe, expect, it } from "vitest";

import {
  type CloseOutForm,
  reasonsLeftByFailureFlag,
  reasonsLeftBySave,
  reasonsLeftByVerification,
  toSave,
} from "@/components/wo/closeout-form";

const FORM: CloseOutForm = {
  symptomId: 1,
  failureModeId: 11,
  failureCauseId: 21,
  failureEffectId: 31,
  failureMechanismId: 41,
  detectionMethodId: 51,
  causeNotDetermined: false,
  repairType: "permanent",
  narrative: "Fuite au joint",
  rootCauseSummary: "",
  correctiveAction: "",
  serviceCost: "",
  isFailure: true,
};

describe("toSave", () => {
  it("saves the whole coding when the cause is known", () => {
    const { coding } = toSave(FORM);
    expect(coding).toMatchObject({
      symptom_id: 1,
      failure_mode_id: 11,
      failure_cause_id: 21,
      failure_effect_id: 31,
      failure_mechanism_id: 41,
      detection_method_id: 51,
      cause_not_determined: false,
    });
  });

  it("keeps the observed mode and effect, and no cause nor mechanism, when the cause is not determined", () => {
    const { coding } = toSave({ ...FORM, causeNotDetermined: true });
    expect(coding).toMatchObject({
      symptom_id: 1,
      failure_mode_id: 11,
      failure_cause_id: null,
      failure_effect_id: 31,
      failure_mechanism_id: null,
      detection_method_id: 51,
      cause_not_determined: true,
    });
  });
});

describe("reasons of a refused close", () => {
  const reason = (code: string | null) => ({ code, text: code ?? "uncoded" });
  const codes = (left: { code: string | null }[]) => left.map((r) => r.code);
  const NOTES = "GATE_CLOSEOUT_CND_NOTES_REQUIRED";
  const CODING = "GATE_CLOSEOUT_FAILURE_CODING_REQUIRED";
  const MODE = "GATE_CLOSEOUT_FAILURE_MODE_REQUIRED";
  const CAUSE = "GATE_CLOSEOUT_FAILURE_CAUSE_REQUIRED";
  const ROOT = "GATE_CLOSEOUT_ROOT_CAUSE_REQUIRED";
  const VERIFY = "GATE_CLOSEOUT_VERIFICATION_REQUIRED";
  const RTS = "GATE_CLOSEOUT_RTS_VERIFICATION_REQUIRED";
  const rule = { allowed: true, notes_min: 10 };

  it("keeps what the saved form still does not answer", () => {
    const all = [NOTES, MODE, CAUSE, ROOT, VERIFY, null].map(reason);
    const unknown = { ...FORM, causeNotDetermined: true };
    expect(codes(reasonsLeftBySave(all, toSave(unknown), rule))).toEqual([VERIFY, null]);
    // The description is still too short, and the policy refuses an unknown cause.
    const short = toSave({ ...unknown, narrative: "Fuite" });
    expect(codes(reasonsLeftBySave(all, short, { ...rule, allowed: false }))).toEqual([
      NOTES,
      ROOT,
      VERIFY,
      null,
    ]);
    const empty = toSave({ ...FORM, failureModeId: null, failureCauseId: null });
    expect(codes(reasonsLeftBySave(all, empty, rule))).toEqual([MODE, CAUSE, ROOT, VERIFY, null]);
  });

  it("keeps the description reason while the rule is not read", () => {
    const all = [NOTES, CODING].map(reason);
    const unknown = { ...FORM, causeNotDetermined: true };
    expect(codes(reasonsLeftBySave(all, toSave({ ...unknown, narrative: "Fuite" }), null))).toEqual(
      [NOTES, CODING],
    );
    expect(codes(reasonsLeftBySave(all, toSave(unknown), null))).toEqual([NOTES, CODING]);
    // A cause that is known asks for no such description.
    expect(codes(reasonsLeftBySave(all, toSave(FORM), null))).toEqual([]);
  });

  it("drops the missing coding only for a coding the close accepts", () => {
    const left = (form: Partial<CloseOutForm>, allowed = true) =>
      codes(
        reasonsLeftBySave([reason(CODING)], toSave({ ...FORM, ...form }), { ...rule, allowed }),
      );
    expect(left({})).toEqual([]);
    expect(left({ failureCauseId: null })).toEqual([CODING]);
    expect(left({ failureModeId: null })).toEqual([CODING]);
    const unknown = { causeNotDetermined: true, failureModeId: null };
    expect(left(unknown)).toEqual([]);
    expect(left({ ...unknown, narrative: "Fuite" })).toEqual([CODING]);
    expect(left(unknown, false)).toEqual([CODING]);
  });

  it("drops the verification reasons a recorded verification answers", () => {
    const all = [NOTES, VERIFY, RTS].map(reason);
    expect(codes(reasonsLeftByVerification(all, "pass", true))).toEqual([NOTES]);
    expect(codes(reasonsLeftByVerification(all, "monitor", false))).toEqual([NOTES, RTS]);
    expect(codes(reasonsLeftByVerification(all, "fail", false))).toEqual([NOTES, VERIFY, RTS]);
  });

  it("drops the coding reasons of an order that is not a real failure", () => {
    const failureOnly = [
      MODE,
      ROOT,
      "GATE_CLOSEOUT_FAILURE_MODE_NOT_GOVERNED",
      "GATE_CLOSEOUT_REFERENCE_MODES_NOT_PUBLISHED",
      "GATE_CLOSEOUT_FMECA_PARTS_REQUIRED",
      "GATE_CLOSEOUT_FMECA_PARTS_OVERRIDE_SIGNATURE_REQUIRED",
    ];
    const always = [VERIFY, "GATE_CLOSEOUT_PARTS_REQUIRED"];
    const all = [...failureOnly, ...always].map(reason);
    expect(codes(reasonsLeftByFailureFlag(all, false))).toEqual(always);
    expect(codes(reasonsLeftByFailureFlag(all, true))).toEqual([...failureOnly, ...always]);
  });
});
