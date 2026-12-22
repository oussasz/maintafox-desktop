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
} from "@/components/wo/closeout-form";
import {
  getWoForCloseOut,
  isRecordChangedElsewhere,
  saveFailureDetail,
  updateWoRca,
  type WoFailureDetail,
} from "@/services/wo-closeout-service";
import { evaluateWoCompletionGates, setWorkOrderFailureFlag } from "@/services/wo-service";
import type { ReferenceValue, WorkOrder } from "@shared/ipc-types";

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

interface Loaded {
  form: CloseOutForm;
  /** What is stored, and the version it was read at (moved along by this sheet's own saves). */
  stored: StoredCloseOut;
  version: number;
  detail: WoFailureDetail | null;
  /** The completion conditions the engine asks of this work order. */
  required: ReadonlySet<string>;
  lists: { symptom: ReferenceValue[]; mode: ReferenceValue[]; cause: ReferenceValue[] };
}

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
    required: new Set(gates.filter((g) => g.required).map((g) => g.code)),
    lists: { symptom, mode, cause },
  };
}

/**
 * Failure coding of a corrective work order: symptom, mode, cause and the written root cause, from
 * Données de référence. Which of them "Terminé" requires is the engine's answer; the other close-out
 * fields (effect, mechanism, notes…) are kept as stored and completed on a PC.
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
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<UserError | null>(null);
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
    setOpen(true);
    void load();
  };

  const edit = (patch: Partial<CloseOutForm>) =>
    setLoaded((l) => (l ? { ...l, form: { ...l.form, ...patch } } : l));

  const setFailure = (isFailure: boolean) =>
    run("exec.coding", async () => {
      if (!loaded) return;
      const updated = await setWorkOrderFailureFlag({
        wo_id: woId,
        is_failure: isFailure,
        expected_row_version: loaded.version,
      });
      const gates = await evaluateWoCompletionGates(woId);
      setLoaded((l) =>
        l
          ? {
              ...l,
              version: updated.row_version,
              form: { ...l.form, isFailure },
              required: new Set(gates.filter((g) => g.required).map((g) => g.code)),
            }
          : l,
      );
    });

  const save = async () => {
    if (!loaded) return;
    const mine = toSave(loaded.form);
    let version = loaded.version;
    let stored = loaded.stored;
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
        if (!isRecordChangedElsewhere(err)) throw err;
        const fresh = await getWoForCloseOut(woId);
        // The coding itself changed elsewhere: show it, never save over it.
        if (!sameStored(storedOf(fresh.wo, fresh.failure_detail), stored)) {
          await load();
          throw err;
        }
        // Only something else of the work order moved (time, a task): save on the new version.
        version = fresh.wo.row_version;
        await persist();
      }
    });
    setLoaded((l) => (l ? { ...l, version, stored } : l));
    if (ok) close();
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
  const failure = form ? realFailureShown(form.isFailure) : true;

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
                <Section>
                  <PickerRow
                    label={marked(t("coding.symptom"), "SYMPTOM")}
                    placeholder={t("common.choose")}
                    options={options(loaded.lists.symptom, form.symptomId)}
                    value={form.symptomId === null ? "" : String(form.symptomId)}
                    onChange={(v) => edit({ symptomId: Number(v) })}
                  />
                  <PickerRow
                    label={marked(t("coding.mode"), "FAILURE_MODE")}
                    placeholder={t("common.choose")}
                    options={options(
                      loaded.lists.mode,
                      form.failureModeId,
                      loaded.detail?.failure_mode_label,
                    )}
                    value={form.failureModeId === null ? "" : String(form.failureModeId)}
                    onChange={(v) => edit({ failureModeId: Number(v) })}
                  />
                  <ToggleRow
                    label={t("coding.causeUnknown")}
                    checked={form.causeNotDetermined}
                    onChange={(v) => edit({ causeNotDetermined: v })}
                  />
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
                <Section>
                  <TextAreaCell
                    label={marked(t("coding.rootCause"), "ROOT_CAUSE")}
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
