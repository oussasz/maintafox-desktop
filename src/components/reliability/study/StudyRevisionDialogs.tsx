/**
 * Revisions of a reliability study (RAMS G1): validating the draft freezes its report with a
 * SHA-256 digest and makes the study read-only; the next revision is opened as a draft to change
 * it again. The revisions dialog lists every validated revision (who, when, the note), checks a
 * revision on request (the stored report still matches its digest; the study still holds what was
 * frozen) and saves the signed report exactly as stored. Validating and opening need `ram.manage`;
 * reading needs `ram.view` (the backend checks both).
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { isExportCancelled } from "@/export";
import { saveBlobWithDialog } from "@/export/download";
import { useFormatters } from "@/hooks/use-formatters";
import { describeAppError } from "@/lib/app-error";
import {
  type ReliabilityStudy,
  type StudyRevision,
  checkReliabilityStudyRevision,
  getReliabilityStudyRevision,
  listReliabilityStudyRevisions,
  openReliabilityStudyRevision,
  validateReliabilityStudy,
} from "@/services/reliability-study-service";
import { pushAppToast } from "@/store/app-toast-store";

import { RAMS_TABLE_FRAME, RamsCallout } from "./rams-ui";

/** Longest validation note the backend keeps (`revision::MAX_VALIDATION_NOTE`). */
export const MAX_VALIDATION_NOTE = 2000;

/** Validates the draft revision (with an optional note) or opens the next one. */
export function StudyRevisionStepDialog({
  open,
  onOpenChange,
  study,
  mode,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  study: ReliabilityStudy;
  mode: "validate" | "open";
  onDone: () => void;
}) {
  const { t } = useTranslation("reliability");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (!open) return;
    setNote("");
    setError(null);
  }, [open]);

  const tooLong = note.length > MAX_VALIDATION_NOTE;
  const submit = async () => {
    if (tooLong) return;
    setBusy(true);
    setError(null);
    try {
      if (mode === "validate") {
        await validateReliabilityStudy(study.id, study.row_version, note.trim() || null);
      } else {
        await openReliabilityStudyRevision(study.id, study.row_version);
      }
      onOpenChange(false);
      onDone();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const next = (study.revision_no ?? 0) + 1;

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {mode === "validate"
              ? t("rams.revisions.validateTitle", { no: study.revision_no ?? 1 })
              : t("rams.revisions.openTitle", { no: next })}
          </DialogTitle>
          <DialogDescription>
            {mode === "validate" ? t("rams.revisions.validateBody") : t("rams.revisions.openBody")}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          {mode === "validate" ? (
            <label className="grid gap-1 text-xs font-medium text-text-secondary">
              {t("rams.revisions.note")}
              <Textarea
                value={note}
                rows={4}
                aria-invalid={tooLong || undefined}
                onChange={(e) => setNote(e.target.value)}
              />
              <span className={tooLong ? "text-tone-danger-fg" : "font-normal text-text-muted"}>
                {t("rams.revisions.noteCount", { n: note.length, max: MAX_VALIDATION_NOTE })}
              </span>
            </label>
          ) : null}
          {error != null ? (
            <RamsCallout tone="danger" title={t("rams.revisions.refused")}>
              {describeAppError(error).title}
            </RamsCallout>
          ) : null}
          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => onOpenChange(false)}
            >
              {t("rams.revisions.cancel")}
            </Button>
            <Button type="submit" loading={busy} disabled={tooLong}>
              {mode === "validate" ? t("rams.revisions.validate") : t("rams.revisions.open")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface RevisionCheck {
  /** The stored report still has the digest recorded at validation. */
  digestOk: boolean | null;
  /** The study still holds what the revision froze; null when it cannot be told. */
  matches: boolean | null;
}

/** Validated revisions of the study, latest first, with an on-demand check and the signed file. */
export function StudyRevisionsDialog({
  open,
  onOpenChange,
  study,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  study: ReliabilityStudy;
}) {
  const { t } = useTranslation("reliability");
  const { formatDateTime } = useFormatters();
  const [rows, setRows] = useState<StudyRevision[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [checks, setChecks] = useState<Record<number, RevisionCheck | "busy">>({});

  useEffect(() => {
    if (!open) return;
    let live = true;
    setRows(null);
    setError(null);
    setChecks({});
    listReliabilityStudyRevisions(study.id)
      .then((r) => {
        if (live) setRows(r);
      })
      .catch((e: unknown) => {
        if (live) setError(e);
      });
    return () => {
      live = false;
    };
  }, [open, study.id]);

  const check = async (r: StudyRevision) => {
    setChecks((c) => ({ ...c, [r.id]: "busy" }));
    try {
      const [stored, matches] = await Promise.all([
        getReliabilityStudyRevision(r.id),
        checkReliabilityStudyRevision(r.id),
      ]);
      setChecks((c) => ({ ...c, [r.id]: { digestOk: stored.revision.digest_ok, matches } }));
    } catch (e) {
      setChecks((c) => Object.fromEntries(Object.entries(c).filter(([id]) => Number(id) !== r.id)));
      pushAppToast({ title: describeAppError(e).title, variant: "destructive" });
    }
  };

  const saveReport = async (r: StudyRevision) => {
    try {
      const stored = await getReliabilityStudyRevision(r.id);
      const safeTitle = study.title.replace(/[^\p{L}\p{N}_-]+/gu, "_").slice(0, 60);
      // The report exactly as stored and signed (its SHA-256 is the revision's digest).
      const path = await saveBlobWithDialog(
        new Blob([stored.report_json], { type: "application/json" }),
        `${safeTitle}-rev${r.revision_no}.json`,
        { filters: [{ name: "JSON", extensions: ["json"] }] },
      );
      pushAppToast({ title: t("rams.revisions.saved"), description: path, variant: "success" });
    } catch (e) {
      if (isExportCancelled(e)) return;
      pushAppToast({ title: describeAppError(e).title, variant: "destructive" });
    }
  };

  const checkText = (c: RevisionCheck) =>
    [
      c.digestOk === true
        ? t("rams.revisions.digestOk")
        : c.digestOk === false
          ? t("rams.revisions.digestBad")
          : t("rams.revisions.digestUnknown"),
      c.matches === true
        ? t("rams.revisions.matches")
        : c.matches === false
          ? t("rams.revisions.changed")
          : t("rams.revisions.matchUnknown"),
    ].join(" · ");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t("rams.revisions.title")}</DialogTitle>
          <DialogDescription>{t("rams.revisions.hint")}</DialogDescription>
        </DialogHeader>
        {error != null ? (
          <RamsCallout tone="danger" title={t("rams.revisions.loadError")}>
            {describeAppError(error).title}
          </RamsCallout>
        ) : rows == null ? (
          <p className="text-sm text-text-muted">{t("rams.revisions.loading")}</p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-text-muted">{t("rams.revisions.none")}</p>
        ) : (
          <div className={RAMS_TABLE_FRAME}>
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-surface-2 text-[11px] uppercase tracking-wide text-text-secondary">
                  <th className="px-3 py-2 text-start">{t("rams.revisions.colRevision")}</th>
                  <th className="px-3 py-2 text-start">{t("rams.revisions.colValidated")}</th>
                  <th className="px-3 py-2 text-start">{t("rams.revisions.colNote")}</th>
                  <th className="px-3 py-2 text-end">
                    <span className="sr-only">{t("rams.revisions.colActions")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const c = checks[r.id];
                  return (
                    <tr key={r.id} className="border-t border-surface-border align-top">
                      <td className="px-3 py-2 font-medium">
                        {t("rams.workspace.header.version", { no: r.revision_no })}
                      </td>
                      <td className="px-3 py-2">
                        {t("rams.revisions.validatedBy", {
                          name: r.validated_by_name ?? t("rams.revisions.unknownUser"),
                          at: formatDateTime(r.validated_at),
                        })}
                        {c && c !== "busy" ? (
                          <p className="mt-1 text-xs text-text-secondary">{checkText(c)}</p>
                        ) : null}
                      </td>
                      <td className="px-3 py-2 whitespace-pre-wrap text-text-secondary">
                        {r.validation_note || "—"}
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex justify-end gap-2">
                          <Button
                            variant="outline"
                            loading={c === "busy"}
                            onClick={() => void check(r)}
                          >
                            {t("rams.revisions.check")}
                          </Button>
                          <Button variant="outline" onClick={() => void saveReport(r)}>
                            {t("rams.revisions.save")}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
