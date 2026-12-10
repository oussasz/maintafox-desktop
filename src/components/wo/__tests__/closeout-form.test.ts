/**
 * What a close-out save sends: "cause non déterminée" leaves the cause and the mechanism empty
 * and keeps the observed failure mode and effect (ISO 14224), so the failure still counts in the
 * analyses by failure mode.
 */
import { describe, expect, it } from "vitest";

import { type CloseOutForm, toSave } from "@/components/wo/closeout-form";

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
