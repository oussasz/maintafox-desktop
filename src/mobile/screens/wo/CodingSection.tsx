import { Stethoscope } from "lucide-react";
import { useCallback, useRef, useState } from "react";

import {
  type CloseOutForm,
  formFromStored,
  realFailureShown,
  sameStored,
  type StoredCloseOut,
  storedOf,
  toSave,
  undeterminedCauseRule,
} from "@/components/wo/closeout-form";
import { failureModeFitsClass } from "@/lib/failure-families";
import {
  getWoForCloseOut,
  isRecordChangedElsewhere,
  saveFailureDetail,
  updateWoRca,
  type WoFailureDetail,
} from "@/services/wo-closeout-service";
import {
  evaluateWoCompletionGates,
  setWorkOrderFailureFlag,
  VersionConflictError,
} from "@/services/wo-service";
import type {
  ReferenceValue,
  UndeterminedCauseRule,
  WoCompletionGate,
  WorkOrder,
} from "@shared/ipc-types";

import { useMobileT } from "../../i18n";
import { useBackStep } from "../../lib/back-steps";
import { readReference } from "../../lib/execution";
import { type UserError, toUserError } from "../../lib/user-error";
import { ErrorBanner } from "../../ui/feedback";
import {
  Actions,
  Button,
  PickerRow,
  Progress,
  Row,
  Section,
  Sheet,
  TextAreaCell,
  ToggleRow,
} from "../../ui/kit";

import { RefusalBanner } from "./RefusalBanner";
import type { RunAction } from "./run-action";

/** What the engine asks of this work order, read from its completion conditions. */
interface Asked {
  required: ReadonlySet<string>;
  /** The close-out policy on a cause not yet known (null: no root cause is asked). */
  causeUnknown: UndeterminedCauseRule | null;
}

interface Loaded extends Asked {
  form: CloseOutForm;
  /** What is stored, and the version it was read at (moved along by this sheet's own saves). */
  stored: StoredCloseOut;
  version: number;
  detail: WoFailureDetail | null;
  /** The description was typed in here: it stays on screen, since a save sends it. */
  descriptionEdited: boolean;
  lists: { symptom: ReferenceValue[]; mode: ReferenceValue[]; cause: ReferenceValue[] };
  classCode: string | null | undefined;
}

const askedBy = (gates: WoCompletionGate[]): Asked => ({
  required: new Set(gates.filter((g) => g.required).map((g) => g.code)),
  causeUnknown: undeterminedCauseRule(gates),
});

async function read(woId: number): Promise<Loaded> {
  const [{ wo, failure_detail }, gates, symptom, mode, cause] = await Promise.all([
    getWoForCloseOut(woId),
    evaluateWoCompletionGates(woId),
    readReference("work.symptom"),
    readReference("work.failure_mode"),
    readReference("work.failure_cause"),
  ]);
  return {
    form: formFromStored(wo, failure_detail),
    stored: storedOf(wo, failure_detail),
    version: wo.row_version,
    detail: failure_detail,
    descriptionEdited: false,
    ...askedBy(gates),
    lists: { symptom, mode, cause },
    classCode: wo.asset_class_code,
  };
}

/**
 * Failure coding of a corrective work order: symptom, mode, cause and the written root cause, from
 * Données de référence. Which of them "Terminé" requires is the engine's answer. With the cause not
 * yet known, the description the close asks for is written here instead of the root cause. The other
 * close-out fields (effect, mechanism…) are kept as stored and completed on a PC.
 */
export function CodingSection({
  wo,
  run,
  busy,
  refusal,
  clearRefusal,
}: {
  wo: WorkOrder;
  run: RunAction;
  busy: boolean;
  refusal: string[] | null;
  clearRefusal: () => void;
}) {
  const { t } = useMobileT();
  const [open, setOpen] = useState(false);
  const [allModes, setAllModes] = useState(false);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<UserError | null>(null);
  /** A save refused after the symptom, mode and cause had already gone through. */
  const [partlySaved, setPartlySaved] = useState(false);
  const close = () => setOpen(false);
  useBackStep(open, close);
  // Only the latest opening may fill the sheet.
  const latest = useRef(0);
  const woId = wo.id;

  const load = useCallback(async () => {
    const request = ++latest.current;
    try {
      const next = await read(woId);
      if (request === latest.current) setLoaded(next);
    } catch (err) {
      if (request === latest.current) setError(toUserError(err, "exec.coding"));
    }
  }, [woId]);

  const show = () => {
    clearRefusal();
    setLoaded(null);
    setError(null);
    setPartlySaved(false);
    setOpen(true);
    void load();
  };

  const edit = (patch: Partial<CloseOutForm>) =>
    setLoaded((l) => (l ? { ...l, form: { ...l.form, ...patch } } : l));

  const describe = (narrative: string) =>
    setLoaded((l) => (l ? { ...l, descriptionEdited: true, form: { ...l.form, narrative } } : l));

  const isConflict = (err: unknown) =>
    err instanceof VersionConflictError || isRecordChangedElsewhere(err);

  /**
   * After a conflict: the version to send again when only something else of the work order moved
   * (time, a task). When what this sheet shows changed elsewhere, it is read again instead and
   * null is answered: never saved over.
   */
  const versionIfUntouched = async (
    stored: StoredCloseOut,
    isFailure: boolean | null,
  ): Promise<number | null> => {
    const fresh = await getWoForCloseOut(woId);
    const untouched =
      (fresh.wo.is_failure ?? null) === isFailure &&
      sameStored(storedOf(fresh.wo, fresh.failure_detail), stored);
    if (untouched) return fresh.wo.row_version;
    await load();
    return null;
  };

  const setFailure = async (isFailure: boolean) => {
    if (!loaded) return;
    setPartlySaved(false);
    await run("exec.coding", async () => {
      const flag = (version: number) =>
        setWorkOrderFailureFlag({
          wo_id: woId,
          is_failure: isFailure,
          expected_row_version: version,
        });
      let updated: WorkOrder;
      try {
        updated = await flag(loaded.version);
      } catch (err) {
        if (!isConflict(err)) throw err;
        const version = await versionIfUntouched(loaded.stored, loaded.form.isFailure);
        if (version === null) throw err;
        updated = await flag(version);
      }
      setLoaded((l) =>
        l ? { ...l, version: updated.row_version, form: { ...l.form, isFailure } } : l,
      );
      // The flag is saved: failing to re-read what is now required is not a refusal of it.
      try {
        const asked = askedBy(await evaluateWoCompletionGates(woId));
        setLoaded((l) => (l ? { ...l, ...asked } : l));
      } catch (err) {
        toUserError(err, "exec.checks");
      }
    });
  };

  const save = async () => {
    if (!loaded) return;
    setPartlySaved(false);
    const mine = toSave(loaded.form);
    let version = loaded.version;
    let stored = loaded.stored;
    let codingSent = false;
    let readAgain = false;
    const persist = async () => {
      const codingChanged = !sameStored({ ...stored, coding: mine.coding }, stored);
      if (codingChanged) {
        const saved = await saveFailureDetail({
          wo_id: woId,
          expected_row_version: version,
          ...mine.coding,
        });
        version = saved.wo_row_version;
        stored = { ...stored, coding: mine.coding };
        codingSent = true;
      }
      if (mine.rootCause !== null && mine.rootCause !== stored.rootCause) {
        version = await updateWoRca({
          wo_id: woId,
          root_cause_summary: mine.rootCause,
          corrective_action_summary: null,
          expected_row_version: version,
        });
        stored = { ...stored, rootCause: mine.rootCause };
      }
    };
    const ok = await run("exec.coding", async () => {
      try {
        await persist();
      } catch (err) {
        if (!isConflict(err)) throw err;
        const next = await versionIfUntouched(stored, loaded.form.isFailure);
        if (next === null) {
          readAgain = true;
          throw err;
        }
        version = next;
        await persist();
      }
    });
    // What was read again after a conflict stands: the old version must not replace it.
    if (!readAgain) setLoaded((l) => (l ? { ...l, version, stored } : l));
    if (ok) close();
    else setPartlySaved(codingSent);
  };

  /** A list's published values; a stored value retired since keeps a line of its own. */
  const options = (values: ReferenceValue[], id: number | null, label?: string | null) => {
    const out = values.map((v) => ({ value: String(v.id), label: v.label }));
    if (id !== null && !values.some((v) => v.id === id)) {
      out.push({ value: String(id), label: label || t("coding.kept") });
    }
    return out;
  };
  const marked = (label: string, gate: string) =>
    loaded?.required.has(gate) ? `${label} (${t("coding.required")})` : label;

  const form = loaded?.form;
  // The machine's own failure modes first; the chosen one always stays listed.
  const fitting = (loaded?.lists.mode ?? []).filter(
    (v) => v.id === form?.failureModeId || failureModeFitsClass(v.code, loaded?.classCode),
  );
  const modes = allModes ? (loaded?.lists.mode ?? []) : fitting;
  const failure = form ? realFailureShown(form.isFailure) : true;
  const causeUnknown = loaded?.causeUnknown ?? null;
  const unknownRefused = causeUnknown?.allowed === false;
  /** The cause is declared not yet known where the policy accepts it: no root cause is asked. */
  const unknownAccepted = form?.causeNotDetermined === true && causeUnknown?.allowed === true;

  return (
    <>
      <Section>
        <Row
          icon={<Stethoscope aria-hidden />}
          title={t("coding.title")}
          subtitle={
            wo.is_failure === false
              ? t("coding.notFailure")
              : wo.root_cause_summary || t("coding.hint")
          }
          chevron
          onClick={show}
        />
      </Section>

      <Sheet open={open} title={t("coding.title")} onClose={close} closeLabel={t("common.close")}>
        <RefusalBanner lines={refusal} />
        <RefusalBanner lines={partlySaved && refusal ? [t("coding.partlySaved")] : []} partial />
        {error ? <ErrorBanner error={error} /> : null}
        {!error && !loaded ? <Progress text={t("common.loading")} /> : null}
        {loaded && form ? (
          <>
            <Section footer={t("coding.realFailureHint")}>
              <ToggleRow
                label={t("coding.realFailure")}
                checked={failure}
                onChange={(v) => void setFailure(v)}
              />
            </Section>

            {failure ? (
              <>
                <Section footer={unknownRefused ? t("coding.causeUnknownRefused") : undefined}>
                  <PickerRow
                    label={marked(t("coding.symptom"), "SYMPTOM")}
                    placeholder={t("common.choose")}
                    options={options(loaded.lists.symptom, form.symptomId)}
                    value={form.symptomId === null ? "" : String(form.symptomId)}
                    onChange={(v) => edit({ symptomId: Number(v) })}
                  />
                  <PickerRow
                    // The engine asks no mode once the cause is declared not determined.
                    label={
                      form.causeNotDetermined
                        ? t("coding.mode")
                        : marked(t("coding.mode"), "FAILURE_MODE")
                    }
                    placeholder={t("common.choose")}
                    options={options(modes, form.failureModeId, loaded.detail?.failure_mode_label)}
                    value={form.failureModeId === null ? "" : String(form.failureModeId)}
                    onChange={(v) => edit({ failureModeId: Number(v) })}
                  />
                  {fitting.length < loaded.lists.mode.length ? (
                    <ToggleRow
                      label={t("coding.allModes")}
                      checked={allModes}
                      onChange={setAllModes}
                    />
                  ) : null}
                  {!unknownRefused || form.causeNotDetermined ? (
                    <ToggleRow
                      label={t("coding.causeUnknown")}
                      checked={form.causeNotDetermined}
                      onChange={(v) => edit({ causeNotDetermined: v })}
                    />
                  ) : null}
                  {!form.causeNotDetermined ? (
                    <PickerRow
                      label={t("coding.cause")}
                      placeholder={t("common.choose")}
                      options={options(
                        loaded.lists.cause,
                        form.failureCauseId,
                        loaded.detail?.failure_cause_label,
                      )}
                      value={form.failureCauseId === null ? "" : String(form.failureCauseId)}
                      onChange={(v) => edit({ failureCauseId: Number(v) })}
                    />
                  ) : null}
                </Section>
                {unknownAccepted || loaded.descriptionEdited ? (
                  <Section
                    footer={
                      unknownAccepted && causeUnknown
                        ? t("coding.descriptionHint", { min: causeUnknown.notes_min })
                        : undefined
                    }
                  >
                    <TextAreaCell
                      label={t("coding.description")}
                      value={form.narrative}
                      onChange={(e) => describe(e.target.value)}
                    />
                  </Section>
                ) : null}
                <Section>
                  <TextAreaCell
                    label={
                      unknownAccepted
                        ? t("coding.rootCause")
                        : marked(t("coding.rootCause"), "ROOT_CAUSE")
                    }
                    value={form.rootCauseSummary}
                    maxLength={1000}
                    onChange={(e) => edit({ rootCauseSummary: e.target.value })}
                  />
                </Section>
                <Actions>
                  <Button variant="go" disabled={busy} onClick={() => void save()}>
                    {t("coding.save")}
                  </Button>
                </Actions>
              </>
            ) : null}
          </>
        ) : null}
      </Sheet>
    </>
  );
}
