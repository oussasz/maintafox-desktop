import { BadgeCheck, CheckCircle2, Factory, HardHat, Leaf, Wrench } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";

import { getReferenceTypeConfig } from "@/components/reference/reference-types";
import { searchAssets } from "@/services/asset-search-service";
import { uploadDiAttachment } from "@/services/di-attachment-service";
import { createDi } from "@/services/di-service";
import { listPublishedReferenceValuesByDomainCode } from "@/services/reference-service";
import { listUrgencyLevels } from "@/services/urgency-scale-service";
import type { AssetSearchResult, DiCreateInput, UrgencyLevel } from "@shared/ipc-types";

import { PhotoButton, PhotoPreview } from "../components/PhotoButton";
import { SyncFreshness } from "../components/SyncFreshness";
import { isSignedIn } from "../hooks/use-session-phase";
import { useAfterBackgroundSync, useSyncStatus } from "../hooks/use-sync-status";
import { useMobileT } from "../i18n";
import { urgencyLevelText } from "../lib/list-labels";
import type { Photo } from "../lib/photo";
import { engineReasons, reasonText, refusalLines } from "../lib/refusal";
import {
  type UnsentPhotos,
  dropUnsentPhotos,
  keepUnsentPhotos,
  updateUnsentPhotos,
  useUnsentPhotos,
} from "../lib/unsent-photos";
import { type UserError, toUserError } from "../lib/user-error";
import { ErrorBanner } from "../ui/feedback";
import {
  Actions,
  BackButton,
  Banner,
  Button,
  PickerRow,
  type PickerOption,
  Progress,
  Row,
  Screen,
  SearchField,
  Section,
  Sheet,
  TextAreaCell,
  TextCell,
  Toast,
  ToggleRow,
} from "../ui/kit";

import { RefusalBanner } from "./wo/RefusalBanner";

/**
 * Attaches the photos of `userId` one by one; returns those not taken, and the engine's reason. The
 * engine records whoever is signed in: once that person is not, the rest is left for their return.
 */
async function attachPhotos(
  userId: number | null,
  diId: number,
  photos: Photo[],
): Promise<{ left: Photo[]; error: unknown }> {
  const left: Photo[] = [];
  let error: unknown = null;
  for (const photo of photos) {
    if (!isSignedIn(userId)) {
      left.push(photo);
      continue;
    }
    try {
      await uploadDiAttachment({
        diId,
        fileName: photo.fileName,
        fileBytes: photo.bytes,
        mimeType: photo.mimeType,
        attachmentType: "photo",
      });
    } catch (err) {
      console.warn("[maintafox-mobile] photo not attached", err);
      left.push(photo);
      error = err;
    }
  }
  return { left, error };
}

const TITLE_MAX = 100;
const DESC_MAX = 1000;
/** Equipment shown per search (the engine ranks them). */
const EQUIPMENT_LIMIT = 20;
const SEARCH_DEBOUNCE_MS = 250;

interface FormLists {
  origin: PickerOption[];
  requestType: PickerOption[];
  symptom: PickerOption[];
  impact: PickerOption[];
  urgency: UrgencyLevel[];
}

type ListsLoad =
  | { kind: "loading" }
  | { kind: "error"; error: UserError }
  | { kind: "ok"; lists: FormLists };

async function readReferenceOptions(
  type: "di.origin" | "di.request_type" | "di.impact" | "work.symptom",
  valueOf: "code" | "id",
): Promise<PickerOption[]> {
  const values = await listPublishedReferenceValuesByDomainCode(
    getReferenceTypeConfig(type).domainCode,
  );
  return values.map((v) => ({ value: valueOf === "id" ? String(v.id) : v.code, label: v.label }));
}

async function readFormLists(): Promise<FormLists> {
  const [origin, requestType, symptom, impact, urgency] = await Promise.all([
    readReferenceOptions("di.origin", "code"),
    readReferenceOptions("di.request_type", "code"),
    // The symptom is stored by its reference value id, the other lists by code (as the desktop).
    readReferenceOptions("work.symptom", "id"),
    readReferenceOptions("di.impact", "code"),
    listUrgencyLevels(),
  ]);
  return { origin, requestType, symptom, impact, urgency };
}

/**
 * Least urgent level of a request flagged "sécurité" (`di::domain::SAFETY_MIN_URGENCY`, CMMS
 * Advisor decision on L4-11): the engine raises a lower urgency to it; the screen chooses it and
 * offers only it or a more urgent level.
 */
const SAFETY_MIN_URGENCY = "urgent";

/** Equipment search in a bottom sheet; the engine ranks the matches. */
function EquipmentPicker({
  open,
  onClose,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (asset: AssetSearchResult) => void;
}) {
  const { t } = useMobileT();
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<AssetSearchResult[] | null>(null);
  const [error, setError] = useState<UserError | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      searchAssets({ query: query.trim() === "" ? null : query.trim(), limit: EQUIPMENT_LIMIT })
        .then((rows) => {
          if (cancelled) return;
          setMatches(rows);
          setError(null);
        })
        .catch((err: unknown) => {
          if (!cancelled) setError(toUserError(err, "report_fault.equipment_search"));
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, open]);

  return (
    <Sheet open={open} title={t("di.equipment")} onClose={onClose} closeLabel={t("common.close")}>
      <SearchField value={query} onChange={setQuery} placeholder={t("di.equipmentSearch")} />
      {error ? <ErrorBanner error={error} /> : null}
      {matches === null && !error ? <Progress text={t("common.loading")} /> : null}
      {matches && matches.length === 0 ? (
        <p className="mf-section__footer" style={{ textAlign: "center" }}>
          {t("di.equipmentNone")}
        </p>
      ) : null}
      {matches && matches.length > 0 ? (
        <Section list label={t("di.equipment")}>
          {matches.map((a) => (
            <li key={a.id}>
              <Row
                icon={<Wrench aria-hidden />}
                iconColor="var(--mf-tile-navy)"
                title={
                  <>
                    <span className="mf-ltr" style={{ fontWeight: 600 }}>
                      {a.asset_code}
                    </span>{" "}
                    {a.asset_name}
                  </>
                }
                subtitle={a.org_path ?? a.org_node_name ?? undefined}
                onClick={() => onPick(a)}
              />
            </li>
          ))}
        </Section>
      ) : null}
    </Sheet>
  );
}

/**
 * "Report a fault": a DI (intervention request) created through the engine's `create_di`.
 * Every list comes from the engine (equipment search, reference data, urgency scale); nothing is
 * declared here. The submitter is the signed-in user.
 */
export function ReportFaultScreen({
  userId,
  initialEquipment = null,
  back,
}: {
  userId: number | null;
  /** The machine the form opens on (from its card). */
  initialEquipment?: AssetSearchResult | null;
  /** Shown when the form was opened from another screen. */
  back?: { label: string; onBack: () => void };
}) {
  const { t, language } = useMobileT();
  const [load, setLoad] = useState<ListsLoad>({ kind: "loading" });
  const [reloadToken, setReloadToken] = useState(0);
  // Set when the lists are re-read after a background sync: they are replaced in place, the form
  // stays on screen and keeps what the technician typed.
  const silentReload = useRef(false);
  const { status } = useSyncStatus();

  const [equipment, setEquipment] = useState(initialEquipment);
  const [pickingEquipment, setPickingEquipment] = useState(false);

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [origin, setOrigin] = useState("");
  const [requestType, setRequestType] = useState("");
  const [symptom, setSymptom] = useState("");
  const [urgency, setUrgency] = useState("");
  const [impact, setImpact] = useState("");
  const [safety, setSafety] = useState(false);
  const [production, setProduction] = useState(false);
  const [environment, setEnvironment] = useState(false);
  const [quality, setQuality] = useState(false);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const unsent = useUnsentPhotos();
  // Sending waits for the photo being made ready: it belongs to this request, not the next.
  const [preparing, setPreparing] = useState(false);

  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const problemsRef = useRef<HTMLDivElement>(null);
  const [submitError, setSubmitError] = useState<UserError | null>(null);
  /** The engine's own reasons for refusing the request, when it gave some. */
  const [refusal, setRefusal] = useState<string[] | null>(null);
  const [savedCode, setSavedCode] = useState<string | null>(null);
  const clearSaved = useCallback(() => setSavedCode(null), []);

  useEffect(() => {
    let cancelled = false;
    const silent = silentReload.current;
    silentReload.current = false;
    if (!silent) setLoad({ kind: "loading" });
    readFormLists()
      .then((lists) => {
        if (!cancelled) setLoad({ kind: "ok", lists });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        // A failed background re-read keeps the lists already on screen; with nothing on screen
        // yet (a sync arrived during the first load) the error is shown, never an endless spinner.
        const error = toUserError(err, "report_fault.lists");
        setLoad((prev) => (silent && prev.kind === "ok" ? prev : { kind: "error", error }));
      });
    return () => {
      cancelled = true;
    };
  }, [reloadToken]);

  useAfterBackgroundSync(status, () => {
    silentReload.current = true;
    setReloadToken((n) => n + 1);
  });

  function resetForm() {
    // Opened from a machine's card, the form stays on that machine.
    setEquipment(initialEquipment);
    setTitle("");
    setDescription("");
    setOrigin("");
    setRequestType("");
    setSymptom("");
    setUrgency("");
    setImpact("");
    setSafety(false);
    setProduction(false);
    setEnvironment(false);
    setQuality(false);
    setPhotos([]);
  }

  async function retryPhotos(entry: UnsentPhotos) {
    updateUnsentPhotos(entry.diId, { trying: true });
    const { left, error } = await attachPhotos(userId, entry.diId, entry.photos);
    if (left.length === 0) dropUnsentPhotos(entry.diId);
    else updateUnsentPhotos(entry.diId, { photos: left, error, trying: false });
  }

  const urgencyLevels = load.kind === "ok" ? load.lists.urgency : [];
  const safetyMinRank = urgencyLevels.find((u) => u.code === SAFETY_MIN_URGENCY)?.rank;
  const rankOf = (code: string) =>
    urgencyLevels.find((u) => u.code === code)?.rank ?? Number.MAX_SAFE_INTEGER;

  /** Ticking "sécurité" takes "Urgent" unless a more urgent level is chosen. */
  function onSafetyChange(next: boolean) {
    setSafety(next);
    if (next && safetyMinRank != null && (urgency === "" || rankOf(urgency) > safetyMinRank)) {
      setUrgency(SAFETY_MIN_URGENCY);
    }
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (preparing) return;
    setSavedCode(null);
    setSubmitError(null);
    setRefusal(null);
    const found: string[] = [];
    const required = (ok: boolean, labelKey: string) => {
      if (!ok) found.push(t("di.required", { field: t(labelKey) }));
    };
    required(equipment !== null, "di.equipment");
    required(title.trim() !== "", "di.subject");
    required(description.trim() !== "", "di.description");
    required(origin !== "", "di.origin");
    required(requestType !== "", "di.requestType");
    required(symptom !== "", "di.symptom");
    required(urgency !== "", "di.urgency");
    required(impact !== "", "di.impact");
    if (equipment && equipment.org_node_id == null) found.push(t("di.noOrgNode"));
    if (userId == null) found.push(t("di.noUser"));
    setProblems(found);
    if (found.length > 0 || equipment === null || equipment.org_node_id == null || userId == null) {
      // Bring the list of what is missing into view (it sits just above the send button).
      requestAnimationFrame(() =>
        problemsRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }),
      );
      return;
    }

    const input: DiCreateInput = {
      equipment_id: equipment.id,
      org_node_id: equipment.org_node_id,
      title: title.trim(),
      description: description.trim(),
      origin_type: origin,
      request_type: requestType,
      symptom_code_id: Number(symptom),
      impact_level: impact,
      production_impact: production,
      safety_flag: safety,
      environmental_flag: environment,
      quality_flag: quality,
      reported_urgency: urgency,
      observed_at: null,
      source_inspection_anomaly_id: null,
      submitter_id: userId,
    };
    setBusy(true);
    try {
      const di = await createDi(input);
      // The request is saved from here on: a photo that fails never sends it a second time.
      const { left, error } = await attachPhotos(userId, di.id, photos);
      if (left.length > 0) {
        keepUnsentPhotos(userId, {
          diId: di.id,
          code: di.code,
          photos: left,
          error,
          trying: false,
        });
      }
      setSavedCode(di.code);
      resetForm();
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      if (engineReasons(err).some((r) => reasonText(r, t, language) !== null)) {
        setRefusal(refusalLines(err, "report_fault.submit", t, language));
      } else {
        setSubmitError(toUserError(err, "report_fault.submit"));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen
      title={t("di.title")}
      subtitle={
        <>
          {t("di.subtitle")}
          <SyncFreshness status={status} />
        </>
      }
      withTabs
      {...(back
        ? { pushed: true, leading: <BackButton label={back.label} onClick={back.onBack} /> }
        : {})}
    >
      {load.kind === "loading" ? <Progress text={t("common.loading")} /> : null}
      {load.kind === "error" ? (
        <ErrorBanner error={load.error} onRetry={() => setReloadToken((n) => n + 1)} />
      ) : null}
      {load.kind === "ok"
        ? (
            [
              ["di.origin", load.lists.origin.length],
              ["di.requestType", load.lists.requestType.length],
              ["di.symptom", load.lists.symptom.length],
              ["di.urgency", load.lists.urgency.length],
              ["di.impact", load.lists.impact.length],
            ] as const
          )
            .filter(([, count]) => count === 0)
            .map(([key]) => (
              <Banner key={key} tone="warning" alert title={t("di.listEmptyTitle")}>
                {t("di.listEmpty", { field: t(key) })}
              </Banner>
            ))
        : null}
      {unsent.map((entry) => (
        <Banner key={entry.diId} tone="warning" alert title={t("photo.notAttachedTitle")}>
          <p className="mf-banner__line">
            {t("photo.notAttached", { code: entry.code, count: entry.photos.length })}
          </p>
          {entry.error
            ? refusalLines(entry.error, "report_fault.photo", t, language).map((line) => (
                <p key={line} className="mf-banner__line">
                  {line}
                </p>
              ))
            : null}
          <Actions row>
            <Button
              variant="tinted"
              disabled={entry.trying}
              onClick={() => void retryPhotos(entry)}
            >
              {t("common.retry")}
            </Button>
            <Button
              variant="plain"
              disabled={entry.trying}
              onClick={() => dropUnsentPhotos(entry.diId)}
            >
              {t("photo.drop")}
            </Button>
          </Actions>
        </Banner>
      ))}
      {load.kind === "ok" ? (
        <form className="mf-form-stack" onSubmit={(e) => void onSubmit(e)} noValidate>
          <Section header={t("di.equipment")}>
            {equipment ? (
              <Row
                icon={<Wrench aria-hidden />}
                iconColor="var(--mf-tile-navy)"
                title={
                  <>
                    <span className="mf-ltr" style={{ fontWeight: 600 }}>
                      {equipment.asset_code}
                    </span>{" "}
                    {equipment.asset_name}
                  </>
                }
                subtitle={equipment.org_path ?? equipment.org_node_name ?? undefined}
                detail={t("di.equipmentChange")}
                onClick={() => setPickingEquipment(true)}
              />
            ) : (
              <Row
                icon={<Wrench aria-hidden />}
                title={t("di.equipmentChoose")}
                tone="tint"
                chevron
                onClick={() => setPickingEquipment(true)}
              />
            )}
          </Section>

          <Section header={t("di.problem")}>
            <TextCell
              label={t("di.subject")}
              value={title}
              maxLength={TITLE_MAX}
              placeholder={t("di.subjectPlaceholder")}
              onChange={(e) => setTitle(e.target.value)}
            />
            <TextAreaCell
              label={t("di.description")}
              value={description}
              maxLength={DESC_MAX}
              placeholder={t("di.descriptionPlaceholder")}
              onChange={(e) => setDescription(e.target.value)}
            />
          </Section>

          <Section
            header={t("di.classification")}
            {...(safety ? { footer: t("di.safetyMinUrgency") } : {})}
          >
            <PickerRow
              label={t("di.origin")}
              options={load.lists.origin}
              value={origin}
              onChange={setOrigin}
              placeholder={t("common.choose")}
            />
            <PickerRow
              label={t("di.requestType")}
              options={load.lists.requestType}
              value={requestType}
              onChange={setRequestType}
              placeholder={t("common.choose")}
            />
            <PickerRow
              label={t("di.symptom")}
              options={load.lists.symptom}
              value={symptom}
              onChange={setSymptom}
              placeholder={t("common.choose")}
            />
            <PickerRow
              label={t("di.urgency")}
              options={load.lists.urgency
                .filter((u) => !safety || safetyMinRank == null || u.rank <= safetyMinRank)
                .map((u) => ({
                  value: u.code,
                  label: urgencyLevelText(u, language),
                  color: u.color_hex,
                }))}
              value={urgency}
              onChange={setUrgency}
              placeholder={t("common.choose")}
            />
            <PickerRow
              label={t("di.impact")}
              options={load.lists.impact}
              value={impact}
              onChange={setImpact}
              placeholder={t("common.choose")}
            />
          </Section>

          <Section header={t("di.flags")}>
            <ToggleRow
              label={t("di.safety")}
              icon={<HardHat aria-hidden />}
              iconColor="var(--mf-red)"
              checked={safety}
              onChange={onSafetyChange}
            />
            <ToggleRow
              label={t("di.production")}
              icon={<Factory aria-hidden />}
              iconColor="var(--mf-orange)"
              checked={production}
              onChange={setProduction}
            />
            <ToggleRow
              label={t("di.environment")}
              icon={<Leaf aria-hidden />}
              iconColor="var(--mf-green)"
              checked={environment}
              onChange={setEnvironment}
            />
            <ToggleRow
              label={t("di.quality")}
              icon={<BadgeCheck aria-hidden />}
              iconColor="var(--mf-tint)"
              checked={quality}
              onChange={setQuality}
            />
          </Section>

          <Section header={t("photo.section")} list={photos.length > 0}>
            {photos.map((photo, index) => (
              <li key={`${photo.fileName}-${index}`} className="mf-photo-item">
                <PhotoPreview photo={photo} alt={t("photo.number", { number: index + 1 })} />
                <Button
                  variant="plain"
                  disabled={busy}
                  onClick={() => setPhotos((all) => all.filter((p) => p !== photo))}
                >
                  {t("photo.remove", { number: index + 1 })}
                </Button>
              </li>
            ))}
          </Section>
          <Actions>
            <PhotoButton
              disabled={busy}
              onPreparing={setPreparing}
              onPhoto={(photo) => setPhotos((all) => [...all, photo])}
            />
          </Actions>

          {problems.length > 0 ? (
            <div ref={problemsRef}>
              <Banner tone="danger" alert title={t("di.problemsTitle")}>
                <ul style={{ margin: 0, paddingInlineStart: 18 }}>
                  {problems.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </Banner>
            </div>
          ) : null}
          {submitError ? <ErrorBanner error={submitError} /> : null}
          <RefusalBanner lines={refusal} />
          <Actions>
            <Button type="submit" variant="attention" disabled={busy || preparing}>
              {busy ? t("di.submitting") : t("di.send")}
            </Button>
          </Actions>
        </form>
      ) : null}
      <EquipmentPicker
        open={pickingEquipment}
        onClose={() => setPickingEquipment(false)}
        onPick={(asset) => {
          setEquipment(asset);
          setPickingEquipment(false);
        }}
      />
      {savedCode ? (
        <Toast onDone={clearSaved}>
          <CheckCircle2 size={24} color="var(--mf-green)" aria-hidden />
          {t("di.success", { code: savedCode })}
        </Toast>
      ) : null}
    </Screen>
  );
}
