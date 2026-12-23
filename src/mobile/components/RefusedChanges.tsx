// A start, resume, pause or finish made offline that the server did not accept (CMMS Advisor decision of
// 2026-12-23): what to do on the machine, and the entries that only this phone still holds.

import { ClipboardList, OctagonAlert } from "lucide-react";
import { useState } from "react";

import type { RefusedWoChange } from "@shared/ipc-types";

import { useMobileT } from "../i18n";
import { useBackStep } from "../lib/back-steps";
import { isolatedT } from "../lib/bidi";
import { formatDateTime } from "../lib/format";
import { Actions, Banner, Button, Row, Section, Sheet } from "../ui/kit";

/** A start or a resume: the server's version was taken. */
export function beganWork(change: RefusedWoChange): boolean {
  return change.action === "start" || change.action === "resume";
}

/** The time left open by a refused start or resume. None when they go on: it keeps running. */
export function leftOpenSince(change: RefusedWoChange): string | null {
  return beganWork(change) && change.situation !== "under_way" ? change.time_open_since : null;
}

/** The sentence of a time still open since a refused start or resume. */
export function timeOpenKey(change: RefusedWoChange): string {
  return `refusedChange.${change.action === "resume" ? "resumeTimeOpen" : "timeOpen"}`;
}

function textKey(change: RefusedWoChange): string {
  if (change.action === "pause" || change.action === "finish") return change.action;
  const resume = change.action === "resume";
  if (change.situation === "under_way") {
    return change.time_open_since ? "resumeUnderWay" : "resumeUnderWayNoTime";
  }
  if (change.situation === "still_yours") {
    // Each names the button to press: a refused resume of an order back to ready is started.
    if (!resume) return "stillYours";
    return change.order_ready ? "resumeReadyAgain" : "resumeStillYours";
  }
  if (change.situation === "reassigned") {
    if (change.assigned_to) return resume ? "resumeReassigned" : "reassigned";
    return resume ? "resumeReassignedNobody" : "reassignedNobody";
  }
  return resume ? "resumeNotReady" : "notReady";
}

/** What was refused and what to do now. "Understood" (while unread) only says it was read. */
export function RefusedChangeBanner({
  change,
  onRead,
}: {
  change: RefusedWoChange;
  onRead: (id: number) => Promise<void>;
}) {
  const { t, language } = useMobileT();
  const [saving, setSaving] = useState(false);
  const at = (iso: string) => formatDateTime(iso, language) ?? iso;
  const openSince = leftOpenSince(change);
  return (
    <Banner tone="danger" alert icon={<OctagonAlert size={24} aria-hidden />}>
      <p className="mf-banner__line">
        {isolatedT(t, `refusedChange.${textKey(change)}`, {
          code: change.wo_code,
          time: at(change.acted_at),
          name: change.assigned_to ?? "",
        })}
      </p>
      {change.finished ? (
        <p className="mf-banner__line">{t("refusedChange.notInService")}</p>
      ) : null}
      {openSince ? (
        <p className="mf-banner__line">
          {isolatedT(t, timeOpenKey(change), { time: at(openSince) })}
        </p>
      ) : null}
      {change.read ? null : (
        <Actions>
          <Button
            variant="gray"
            disabled={saving}
            onClick={() => {
              setSaving(true);
              void onRead(change.id).finally(() => setSaving(false));
            }}
          >
            {t("refusedChange.understood")}
          </Button>
        </Actions>
      )}
    </Banner>
  );
}

export function hasKeptEntries(change: RefusedWoChange): boolean {
  return Boolean(
    change.conclusion || change.root_cause || change.corrective_action || change.no_parts_used,
  );
}

function KeptEntries({ change }: { change: RefusedWoChange }) {
  const { t } = useMobileT();
  const texts = [
    { label: t("exec.conclusion"), value: change.conclusion },
    { label: t("coding.rootCause"), value: change.root_cause },
    { label: t("refusedChange.correctiveAction"), value: change.corrective_action },
  ];
  return (
    <>
      {texts.map(({ label, value }) =>
        value ? (
          <Section key={label} header={label}>
            <div className="mf-row mf-data" style={{ whiteSpace: "pre-wrap" }}>
              {value}
            </div>
          </Section>
        ) : null,
      )}
      {change.no_parts_used ? (
        <Section>
          <Row title={t("exec.noParts")} />
        </Section>
      ) : null}
    </>
  );
}

/** The kept entries, one row per refused change, read or not: they exist nowhere else. */
export function KeptEntriesSection({ changes }: { changes: RefusedWoChange[] }) {
  const { t, language } = useMobileT();
  const [openedId, setOpenedId] = useState<number | null>(null);
  const kept = changes.filter(hasKeptEntries);
  const opened = kept.find((change) => change.id === openedId) ?? null;
  const close = () => setOpenedId(null);
  useBackStep(opened !== null, close);
  if (kept.length === 0) return null;
  return (
    <>
      <Section list header={t("refusedChange.kept")}>
        {kept.map((change) => (
          <li key={change.id}>
            <Row
              icon={<ClipboardList aria-hidden />}
              title={<span className="mf-ltr">{change.wo_code}</span>}
              subtitle={
                <>
                  <bdi>{change.wo_title}</bdi> · {formatDateTime(change.acted_at, language)}
                </>
              }
              chevron
              onClick={() => setOpenedId(change.id)}
            />
          </li>
        ))}
      </Section>
      <Sheet
        open={opened !== null}
        title={opened?.wo_code ?? ""}
        onClose={close}
        closeLabel={t("common.close")}
      >
        {opened ? <KeptEntries change={opened} /> : null}
      </Sheet>
    </>
  );
}
