/**
 * Training sessions and attendance: plan a session (course, certification it leads to, dates,
 * place, instructor), register people, record the result. A passed session that leads to a
 * certification issues it automatically (backend), valid for the certification's period.
 */
import type { ColumnDef } from "@tanstack/react-table";
import { GraduationCap, Plus, UserPlus } from "lucide-react";
import { type MutableRefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { PermissionGate } from "@/components/PermissionGate";
import { DataTable } from "@/components/data/DataTable";
import { EntityFormDialog, EntityFormFooter, EntityFormSection } from "@/components/entity-form";
import { FormField } from "@/components/ui/FormField";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { DateTimeLocalField } from "@/components/ui/date-time-local-field";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { PanelHeader } from "@/components/ui/panel-header";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { StatusChip } from "@/components/ui/status-chip";
import { holdForBadTime } from "@/components/ui/time-input";
import { mfLayout } from "@/design-system/tokens";
import type { Tone } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { usePermissions } from "@/hooks/use-permissions";
import {
  listTrainingAttendance,
  listTrainingSessions,
  upsertTrainingAttendance,
  upsertTrainingSession,
} from "@/services/qualification-service";
import type {
  CertificationType,
  Personnel,
  TrainingAttendance,
  TrainingSession,
} from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

import {
  decideAttendanceResult,
  isValidAttendanceScore,
  parseAttendanceScore,
} from "./attendance-result";
import { todayIso } from "./qualification-tones";
import { personLabel } from "./use-qualification-lookups";

export const ATTENDANCE_STATUSES = [
  "registered",
  "attended",
  "passed",
  "failed",
  "no_show",
] as const;
export const ATTENDANCE_TONE: Record<string, Tone> = {
  registered: "info",
  attended: "progress",
  passed: "success",
  failed: "danger",
  no_show: "warning",
};

/** Pass mark proposed for a new session (editable per session). */
export const DEFAULT_PASS_SCORE = 70;

interface SessionDraft {
  id: number | null;
  row_version: number | null;
  course_code: string;
  certification_type_id: string;
  start: string;
  end: string;
  location: string;
  instructor_id: string;
  min_pass_score: string;
}

function toIso(local: string): string {
  // `YYYY-MM-DDTHH:MM` (local) → RFC 3339 in UTC.
  const d = new Date(local);
  return Number.isNaN(d.getTime()) ? local : d.toISOString();
}

function toLocal(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function newDraft(certTypeId: number | null, certTypes: CertificationType[]): SessionDraft {
  const day = todayIso();
  const ct = certTypes.find((c) => c.id === certTypeId);
  return {
    id: null,
    row_version: null,
    course_code: ct ? ct.code : "",
    certification_type_id: certTypeId != null ? String(certTypeId) : "",
    start: `${day}T08:00`,
    end: `${day}T16:00`,
    location: "",
    instructor_id: "",
    min_pass_score: String(DEFAULT_PASS_SCORE),
  };
}

export interface TrainingSessionsPanelProps {
  people: Personnel[];
  /** The people list is empty because the user may not read personnel (pickers say so). */
  peopleRestricted?: boolean;
  certTypes: CertificationType[];
  /** Opens the "new session" form for this certification (from the renewal plan). */
  presetCertificationTypeId?: number | null;
  onPresetConsumed?: () => void;
  onChanged?: () => void;
}

export function TrainingSessionsPanel({
  people,
  peopleRestricted = false,
  certTypes,
  presetCertificationTypeId,
  onPresetConsumed,
  onChanged,
}: TrainingSessionsPanelProps) {
  const { t } = useTranslation("training");
  const { formatDateTime } = useFormatters();
  const { can } = usePermissions();
  const canManage = can(P.TRN_MANAGE);
  const [sessions, setSessions] = useState<TrainingSession[]>([]);
  const [attendance, setAttendance] = useState<TrainingAttendance[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [draft, setDraft] = useState<SessionDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [newAttendee, setNewAttendee] = useState("");

  const personById = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  const certById = useMemo(() => new Map(certTypes.map((c) => [c.id, c])), [certTypes]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [s, a] = await Promise.all([
        listTrainingSessions(),
        listTrainingAttendance({ limit: 5000 }),
      ]);
      setSessions([...s].sort((x, y) => y.scheduled_start.localeCompare(x.scheduled_start)));
      setAttendance(a);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (presetCertificationTypeId != null && canManage) {
      setDraft(newDraft(presetCertificationTypeId, certTypes));
      onPresetConsumed?.();
    }
  }, [presetCertificationTypeId, canManage, certTypes, onPresetConsumed]);

  const selected = sessions.find((s) => s.id === selectedId) ?? null;
  const roster = useMemo(
    () => attendance.filter((a) => a.session_id === selectedId),
    [attendance, selectedId],
  );
  const countBySession = useMemo(() => {
    const m = new Map<number, number>();
    for (const a of attendance) m.set(a.session_id, (m.get(a.session_id) ?? 0) + 1);
    return m;
  }, [attendance]);

  const draftValid =
    draft != null &&
    draft.course_code.trim() !== "" &&
    draft.start !== "" &&
    draft.end !== "" &&
    draft.end > draft.start &&
    Number.isInteger(Number(draft.min_pass_score)) &&
    Number(draft.min_pass_score) >= 0 &&
    Number(draft.min_pass_score) <= 100;

  const saveSession = async () => {
    if (holdForBadTime()) return;
    if (!draft || !draftValid) return;
    setSaving(true);
    try {
      const saved = await upsertTrainingSession({
        id: draft.id,
        expected_row_version: draft.row_version,
        course_code: draft.course_code.trim(),
        certification_type_id: draft.certification_type_id
          ? Number(draft.certification_type_id)
          : null,
        scheduled_start: toIso(draft.start),
        scheduled_end: toIso(draft.end),
        location: draft.location.trim() || null,
        instructor_id: draft.instructor_id ? Number(draft.instructor_id) : null,
        min_pass_score: Number(draft.min_pass_score),
      });
      setDraft(null);
      setSelectedId(saved.id);
      await load();
      onChanged?.();
    } catch {
      // Reported by the global toast.
    } finally {
      setSaving(false);
    }
  };

  const register = async () => {
    if (!selected || newAttendee === "") return;
    try {
      await upsertTrainingAttendance({
        id: null,
        expected_row_version: null,
        session_id: selected.id,
        personnel_id: Number(newAttendee),
        attendance_status: "registered",
        completed_at: null,
        score: null,
      });
      setNewAttendee("");
      await load();
    } catch {
      // Reported by the global toast.
    }
  };

  const recordResult = async (a: TrainingAttendance, status: string, score: number | null) => {
    try {
      await upsertTrainingAttendance({
        id: a.id,
        expected_row_version: a.row_version,
        session_id: a.session_id,
        personnel_id: a.personnel_id,
        attendance_status: status,
        completed_at:
          status === "passed" || status === "failed" || status === "attended"
            ? (a.completed_at ?? selected?.scheduled_end ?? new Date().toISOString())
            : a.completed_at,
        score,
      });
      await load();
      onChanged?.();
    } catch {
      // Reported by the global toast.
    }
  };

  /** A result waiting for the user's confirmation (certificate issue, or "passed" turned "failed"). */
  const [pending, setPending] = useState<PendingResult | null>(null);
  /** Scores typed in the roster: kept here so a re-render of the table never loses them. */
  const scoresRef = useRef(new Map<number, string>());

  const selectSession = useCallback(
    (id: number) => {
      // Re-clicking the open session keeps the scores typed and not yet saved.
      if (id === selectedId) return;
      scoresRef.current.clear();
      setSelectedId(id);
    },
    [selectedId],
  );

  const chooseResult = (line: AttendanceLine, status: string) => {
    const a = line.attendance;
    const decision = decideAttendanceResult({
      status,
      rawScore: scoresRef.current.get(a.id) ?? scoreText(a),
      passMark: line.passMark,
      issuesCertification: line.issuesCertification,
    });
    if (decision.action === "invalid") return;
    if (decision.action === "confirm") {
      setPending({
        line,
        status: decision.status,
        demoted: decision.demoted,
        score: decision.score,
      });
      return;
    }
    void recordResult(a, status, decision.score);
  };
  // The cells of the roster keep their identity (a typed score survives a refresh): they call the
  // latest handler through this ref.
  const chooseRef = useRef(chooseResult);
  chooseRef.current = chooseResult;

  const sessionLines = useMemo<SessionLine[]>(() => {
    const now = new Date().toISOString();
    return sessions.map((s) => ({
      session: s,
      title:
        (s.certification_type_id != null
          ? certById.get(s.certification_type_id)?.name
          : undefined) ?? s.course_code,
      selected: s.id === selectedId,
      upcoming: s.scheduled_start >= now,
      attendees: countBySession.get(s.id) ?? 0,
    }));
  }, [sessions, certById, selectedId, countBySession]);

  const rosterLines = useMemo<AttendanceLine[]>(
    () =>
      selected == null
        ? []
        : roster.map((a) => {
            const p = personById.get(a.personnel_id);
            return {
              attendance: a,
              personName: p ? personLabel(p) : "—",
              passMark: selected.min_pass_score,
              issuesCertification: selected.certification_type_id != null,
            };
          }),
    [roster, selected, personById],
  );

  const sessionColumns = useMemo<ColumnDef<SessionLine>[]>(
    () => [
      {
        id: "course",
        header: t("sessions.course"),
        enableSorting: false,
        meta: { frozen: true },
        cell: ({ row: { original: l } }) => (
          <div className="flex items-center gap-f8">
            <Button
              type="button"
              variant="link"
              size="compact"
              className="px-0 font-medium"
              aria-pressed={l.selected}
              onClick={() => selectSession(l.session.id)}
            >
              {l.title}
            </Button>
            <span className="text-xs text-text-muted">
              {t("sessions.attendees", { count: l.attendees })}
            </span>
          </div>
        ),
      },
      {
        id: "when",
        header: t("col.when"),
        enableSorting: false,
        cell: ({ row: { original: l } }) => (
          <span className="tabular-nums">{formatDateTime(l.session.scheduled_start)}</span>
        ),
      },
      {
        id: "location",
        header: t("sessions.location"),
        enableSorting: false,
        // Takes the width left over, so a long room name is cut rather than pushing the state out.
        meta: { grow: true, growMinClass: "min-w-[9rem]" },
        cell: ({ row: { original: l } }) =>
          l.session.location ? (
            <span title={l.session.location}>{l.session.location}</span>
          ) : (
            <span className="text-text-muted">—</span>
          ),
      },
      {
        id: "status",
        header: t("col.status"),
        enableSorting: false,
        cell: ({ row: { original: l } }) => (
          <StatusChip
            label={l.upcoming ? t("sessions.upcoming") : t("sessions.past")}
            tone={l.upcoming ? "info" : "neutral"}
          />
        ),
      },
    ],
    [t, formatDateTime, selectSession],
  );

  const rosterColumns = useMemo<ColumnDef<AttendanceLine>[]>(
    () => [
      {
        id: "person",
        header: t("col.person"),
        enableSorting: false,
        meta: { frozen: true },
        cell: ({ row }) => <span className="font-medium">{row.original.personName}</span>,
      },
      {
        id: "status",
        header: t("col.status"),
        enableSorting: false,
        cell: ({ row: { original: l } }) => (
          <StatusChip
            label={t(`attendance.${l.attendance.attendance_status}`, {
              defaultValue: l.attendance.attendance_status,
            })}
            tone={ATTENDANCE_TONE[l.attendance.attendance_status] ?? "neutral"}
            flow="training"
            code={l.attendance.attendance_status}
          />
        ),
      },
      {
        id: "score",
        header: t("col.score"),
        enableSorting: false,
        cell: ({ row }) => (
          <AttendanceScoreCell line={row.original} canManage={canManage} scores={scoresRef} />
        ),
      },
      {
        id: "actions",
        header: () => <span className="sr-only">{t("col.actions")}</span>,
        enableSorting: false,
        enableResizing: false,
        meta: { className: "text-end" },
        cell: ({ row }) =>
          canManage ? <AttendanceResultSelect line={row.original} onChoose={chooseRef} /> : null,
      },
    ],
    [t, canManage],
  );

  if (error && sessions.length === 0)
    return <ErrorState error={error} onRetry={() => void load()} retrying={loading} />;
  if (loading && sessions.length === 0) return <LoadingState />;

  const registered = new Set(roster.map((a) => a.personnel_id));
  const instructor =
    selected?.instructor_id != null ? personById.get(selected.instructor_id) : undefined;

  return (
    <div className="[container-type:inline-size]">
      {/* Side by side only when the panel itself is wide enough; each table scrolls in its frame. */}
      <div className="grid grid-cols-1 gap-f21 [@container(min-width:1340px)]:grid-cols-2">
        <section className="min-w-0 space-y-f13">
          <PanelHeader
            level={3}
            title={t("sessions.title")}
            actions={
              <PermissionGate permission={P.TRN_MANAGE}>
                <Button
                  className={mfLayout.primaryAction}
                  onClick={() => setDraft(newDraft(null, certTypes))}
                >
                  <Plus aria-hidden />
                  {t("sessions.add")}
                </Button>
              </PermissionGate>
            }
          />
          {sessions.length === 0 ? (
            <EmptyState
              icon={<GraduationCap className="size-f34" aria-hidden />}
              title={t("sessions.empty")}
              description={t("sessions.emptyHint")}
            />
          ) : (
            <DataTable
              columns={sessionColumns}
              data={sessionLines}
              density="compact"
              paginated={false}
              onRowClick={(l) => selectSession(l.session.id)}
              isRowSelected={(l) => l.selected}
              scrollLabel={t("sessions.title")}
              storageKey="training-sessions"
            />
          )}
        </section>

        <section className="min-w-0 space-y-f13">
          {selected == null ? (
            <EmptyState
              icon={<GraduationCap className="size-f34" aria-hidden />}
              title={t("sessions.selectHint")}
            />
          ) : (
            <>
              <PanelHeader
                level={3}
                title={
                  selected.certification_type_id != null
                    ? (certById.get(selected.certification_type_id)?.name ?? selected.course_code)
                    : selected.course_code
                }
                description={
                  <>
                    {formatDateTime(selected.scheduled_start)} →{" "}
                    {formatDateTime(selected.scheduled_end)}
                    {instructor ? ` · ${t("sessions.instructor")} ${personLabel(instructor)}` : ""}
                    {` · ${t("sessions.passMark", { score: selected.min_pass_score })}`}
                    {selected.certification_type_id != null
                      ? ` · ${t("sessions.issuesCertification")}`
                      : ""}
                  </>
                }
                actions={
                  canManage ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        setDraft({
                          id: selected.id,
                          row_version: selected.row_version,
                          course_code: selected.course_code,
                          certification_type_id:
                            selected.certification_type_id != null
                              ? String(selected.certification_type_id)
                              : "",
                          start: toLocal(selected.scheduled_start),
                          end: toLocal(selected.scheduled_end),
                          location: selected.location ?? "",
                          instructor_id:
                            selected.instructor_id != null ? String(selected.instructor_id) : "",
                          min_pass_score: String(selected.min_pass_score),
                        })
                      }
                    >
                      {t("sessions.edit")}
                    </Button>
                  ) : null
                }
              />

              {canManage ? (
                <div className="flex flex-wrap items-end gap-f8">
                  <FormField
                    name="attendee"
                    label={t("sessions.registerPerson")}
                    className="min-w-[240px] flex-1"
                  >
                    <Select
                      value={newAttendee}
                      onValueChange={setNewAttendee}
                      disabled={peopleRestricted}
                    >
                      <SelectTrigger id="attendee">
                        <SelectValue placeholder={t("sessions.choosePerson")} />
                      </SelectTrigger>
                      <SelectContent>
                        {people
                          .filter((p) => !registered.has(p.id))
                          .map((p) => (
                            <SelectItem key={p.id} value={String(p.id)}>
                              {personLabel(p)}
                            </SelectItem>
                          ))}
                      </SelectContent>
                    </Select>
                  </FormField>
                  <Button
                    variant="outline"
                    disabled={newAttendee === ""}
                    onClick={() => void register()}
                  >
                    <UserPlus aria-hidden />
                    {t("sessions.register")}
                  </Button>
                </div>
              ) : null}
              {canManage && peopleRestricted ? (
                <p className="text-xs text-text-muted">{t("sessions.peopleRestricted")}</p>
              ) : null}

              <DataTable
                key={selectedId}
                columns={rosterColumns}
                data={rosterLines}
                density="compact"
                paginated={false}
                emptyMessage={t("sessions.noAttendees")}
                scrollLabel={t("col.person")}
                storageKey="training-attendance"
              />
            </>
          )}
        </section>
      </div>

      <ConfirmDialog
        open={pending != null}
        onOpenChange={(o) => !o && setPending(null)}
        title={
          pending?.demoted
            ? t("sessions.recordedAsFailedTitle")
            : t("sessions.issueCertificateTitle")
        }
        description={
          pending?.demoted
            ? t("sessions.recordedAsFailed", {
                person: pending.line.personName,
                score: pending.score,
                passMark: pending.line.passMark,
              })
            : t("sessions.issueCertificate", { person: pending?.line.personName ?? "" })
        }
        confirmLabel={pending?.demoted ? t("sessions.recordAsFailed") : t("sessions.recordPassed")}
        onConfirm={async () => {
          if (pending) await recordResult(pending.line.attendance, pending.status, pending.score);
        }}
      />

      <EntityFormDialog
        open={draft != null}
        onOpenChange={(o) => !o && !saving && setDraft(null)}
        title={draft?.id ? t("sessions.editTitle") : t("sessions.addTitle")}
        description={t("sessions.formDescription")}
        footer={
          <EntityFormFooter
            cancelLabel={t("action.cancel")}
            primaryLabel={t("action.save")}
            onCancel={() => setDraft(null)}
            cancelDisabled={saving}
            primaryType="button"
            onPrimary={() => void saveSession()}
            primaryDisabled={!draftValid}
            primaryLoading={saving}
          />
        }
      >
        {draft ? (
          <EntityFormSection title={t("sessions.formSection")}>
            <div className="field-row grid gap-3 sm:grid-cols-2">
              <FormField name="ts-cert" label={t("sessions.leadsTo")} className="sm:col-span-2">
                <Select
                  value={draft.certification_type_id || "__none__"}
                  onValueChange={(v) => {
                    const id = v === "__none__" ? "" : v;
                    const ct = certById.get(Number(id));
                    setDraft({
                      ...draft,
                      certification_type_id: id,
                      course_code: draft.course_code || (ct?.code ?? ""),
                    });
                  }}
                >
                  <SelectTrigger id="ts-cert">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">{t("sessions.noCertification")}</SelectItem>
                    {certTypes
                      .filter((c) => c.is_active)
                      .map((c) => (
                        <SelectItem key={c.id} value={String(c.id)}>
                          {c.name}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </FormField>
              <FormField
                name="ts-course"
                label={t("sessions.course")}
                required
                className="sm:col-span-2"
              >
                <Input
                  id="ts-course"
                  value={draft.course_code}
                  onChange={(e) => setDraft({ ...draft, course_code: e.target.value })}
                />
              </FormField>
              <DateTimeLocalField
                id="ts-start"
                label={t("sessions.start")}
                value={draft.start}
                onChange={(v) => setDraft({ ...draft, start: v })}
              />
              <DateTimeLocalField
                id="ts-end"
                label={t("sessions.end")}
                value={draft.end}
                minDate={draft.start.slice(0, 10)}
                onChange={(v) => setDraft({ ...draft, end: v })}
              />
              {draft.end !== "" && draft.start !== "" && draft.end <= draft.start ? (
                <p className="text-sm text-status-danger sm:col-span-2" role="alert">
                  {t("sessions.endBeforeStart")}
                </p>
              ) : null}
              <FormField name="ts-location" label={t("sessions.location")}>
                <Input
                  id="ts-location"
                  value={draft.location}
                  onChange={(e) => setDraft({ ...draft, location: e.target.value })}
                />
              </FormField>
              <FormField name="ts-pass" label={t("sessions.passScore")}>
                <Input
                  id="ts-pass"
                  inputMode="numeric"
                  value={draft.min_pass_score}
                  onChange={(e) => setDraft({ ...draft, min_pass_score: e.target.value })}
                />
              </FormField>
              <FormField
                name="ts-instructor"
                label={t("sessions.instructor")}
                className="sm:col-span-2"
              >
                <Select
                  value={draft.instructor_id || "__none__"}
                  onValueChange={(v) =>
                    setDraft({ ...draft, instructor_id: v === "__none__" ? "" : v })
                  }
                >
                  <SelectTrigger id="ts-instructor">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">{t("sessions.externalInstructor")}</SelectItem>
                    {people.map((p) => (
                      <SelectItem key={p.id} value={String(p.id)}>
                        {personLabel(p)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {peopleRestricted ? (
                  <p className="mt-1 text-xs text-text-muted">{t("sessions.peopleRestricted")}</p>
                ) : null}
              </FormField>
            </div>
          </EntityFormSection>
        ) : null}
      </EntityFormDialog>
    </div>
  );
}

/** One session as a table line. */
interface SessionLine {
  session: TrainingSession;
  title: string;
  selected: boolean;
  upcoming: boolean;
  attendees: number;
}

/** One attendee of the selected session as a table line. */
interface AttendanceLine {
  attendance: TrainingAttendance;
  personName: string;
  passMark: number;
  /** Recording "passed" issues the session's certification (backend). */
  issuesCertification: boolean;
}

interface PendingResult {
  line: AttendanceLine;
  status: string;
  demoted: boolean;
  score: number | null;
}

function scoreText(a: TrainingAttendance): string {
  return a.score != null ? String(a.score) : "";
}

/** The score of an attendee: an editable field with the pass-mark warning, or the figure. */
function AttendanceScoreCell({
  line,
  canManage,
  scores,
}: {
  line: AttendanceLine;
  canManage: boolean;
  scores: MutableRefObject<Map<number, string>>;
}) {
  const { t } = useTranslation("training");
  const a = line.attendance;
  const [score, setScore] = useState(scores.current.get(a.id) ?? scoreText(a));
  if (!canManage) return <span className="tabular-nums">{a.score ?? "—"}</span>;
  const parsed = parseAttendanceScore(score);
  const belowPassMark = parsed != null && isValidAttendanceScore(parsed) && parsed < line.passMark;
  return (
    <div className="flex items-center gap-f8">
      <Input
        aria-label={t("col.score")}
        className="w-24"
        inputMode="decimal"
        value={score}
        onChange={(e) => {
          setScore(e.target.value);
          scores.current.set(a.id, e.target.value);
        }}
      />
      {belowPassMark ? (
        <span className="text-xs text-tone-warning-fg">
          {t("sessions.belowPassMark", { score: line.passMark })}
        </span>
      ) : null}
    </div>
  );
}

/** Records the result of one attendee (the panel asks first where a result needs confirming). */
function AttendanceResultSelect({
  line,
  onChoose,
}: {
  line: AttendanceLine;
  onChoose: MutableRefObject<(line: AttendanceLine, status: string) => void>;
}) {
  const { t } = useTranslation("training");
  return (
    <Select value="" onValueChange={(status) => onChoose.current(line, status)}>
      <SelectTrigger
        className="w-40"
        aria-label={t("sessions.recordResult", { person: line.personName })}
      >
        <SelectValue placeholder={t("sessions.recordResultShort")} />
      </SelectTrigger>
      <SelectContent>
        {ATTENDANCE_STATUSES.map((s) => (
          <SelectItem key={s} value={s}>
            {t(`attendance.${s}`)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
