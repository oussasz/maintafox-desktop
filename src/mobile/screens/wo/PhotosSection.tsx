import { Camera, CloudUpload } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import {
  type WoAttachment,
  type WoAttachmentPhase,
  listWoAttachments,
  uploadWoAttachment,
} from "@/services/wo-closeout-service";
import type { WorkOrder } from "@shared/ipc-types";

import { PhotoButton, PhotoPreview } from "../../components/PhotoButton";
import { useMobileT } from "../../i18n";
import { useBackStep } from "../../lib/back-steps";
import { formatDateTime } from "../../lib/format";
import type { Photo } from "../../lib/photo";
import { refusalLines } from "../../lib/refusal";
import {
  dropWoPhoto,
  keepWoPhoto,
  updateWoPhoto,
  useWoPhotoDrops,
  useWoPhotos,
} from "../../lib/unsent-photos";
import { type UserError, toUserError } from "../../lib/user-error";
import { ErrorBanner } from "../../ui/feedback";
import { Actions, Banner, Button, Row, Section, Segmented, Sheet } from "../../ui/kit";

import { RefusalBanner } from "./RefusalBanner";
import type { RunAction } from "./run-action";

/** The moments a photo can be taken at: the engine's closed list, as on the PC. */
const PHASES: WoAttachmentPhase[] = ["before", "during", "after", "evidence"];

/**
 * The photos of the work order: taken with the camera, looked at, tagged with the moment and kept
 * by the engine, which sends them at the next synchronisation. Who may add one, and on which work
 * order, is the engine's answer. A photo not added yet survives leaving the work order.
 */
export function PhotosSection({
  wo,
  userId,
  revision,
  run,
  busy,
  clearRefusal,
  waitingOnly = false,
}: {
  wo: WorkOrder;
  userId: number;
  /** Changes each time the work order is read again. */
  revision: unknown;
  run: RunAction;
  busy: boolean;
  clearRefusal: () => void;
  /** The work order cannot be read: only the photo not added yet is shown, if there is one. */
  waitingOnly?: boolean;
}) {
  const { t, language } = useMobileT();
  const [rows, setRows] = useState<WoAttachment[]>([]);
  const [error, setError] = useState<UserError | null>(null);
  const woId = wo.id;
  const pending = useWoPhotos().find((entry) => entry.wo.id === woId);
  const refusedWith = pending?.error ?? null;
  const refusal = useMemo(
    () => (refusedWith ? refusalLines(refusedWith, "exec.photo", t, language) : null),
    [refusedWith, t, language],
  );
  const locked = busy || (pending?.sending ?? false);
  const [saved, setSaved] = useState(false);
  // Closing the sheet (a stray swipe, Back) keeps the photo: it is deleted only on request.
  const [looking, setLooking] = useState(false);
  const close = () => setLooking(false);
  useBackStep(looking, close);
  // While a retake is made ready, the old photo is neither added nor deleted.
  const [preparing, setPreparing] = useState(false);
  const discard = (photo: Photo) => {
    dropWoPhoto(photo);
    setLooking(false);
  };
  const keep = (photo: Photo, phase: WoAttachmentPhase) =>
    keepWoPhoto(userId, { wo, photo, phase, error: null, sending: false });

  // Read again when a waiting photo goes: it may have been added from a screen since closed.
  const drops = useWoPhotoDrops();
  useEffect(() => {
    if (waitingOnly) return undefined;
    let cancelled = false;
    listWoAttachments(woId)
      .then((all) => {
        if (cancelled) return;
        setRows(all.filter((a) => a.mime_type.startsWith("image/")));
        setError(null);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(toUserError(err, "exec.photos"));
      });
    return () => {
      cancelled = true;
    };
  }, [woId, revision, drops, waitingOnly]);

  const save = async (taken: Photo, phase: WoAttachmentPhase) => {
    updateWoPhoto(taken, { error: null, sending: true });
    const ok = await run("exec.photo", async () => {
      try {
        await uploadWoAttachment({
          woId,
          fileName: taken.fileName,
          fileBytes: taken.bytes,
          mimeType: taken.mimeType,
          phase,
        });
      } catch (err) {
        updateWoPhoto(taken, { error: err, sending: false });
        throw err;
      }
      // Here and not after `run`: it is saved, whether or not this screen is still open.
      dropWoPhoto(taken);
    });
    if (ok) {
      setSaved(true);
      setLooking(false);
    }
  };

  if (waitingOnly && !pending) return null;

  return (
    <>
      {waitingOnly ? null : (
        <Section header={t("photo.section")} list={rows.length > 0}>
          {rows.map((row) => (
            <li key={row.id}>
              <Row
                icon={<Camera aria-hidden />}
                iconColor="var(--mf-tile-navy)"
                title={row.phase ? t(`photo.phases.${row.phase}`) : t("photo.one")}
                subtitle={formatDateTime(row.uploaded_at, language) ?? undefined}
              />
            </li>
          ))}
          {rows.length === 0 ? <Row title={t("photo.none")} /> : null}
        </Section>
      )}
      {error ? <ErrorBanner error={error} /> : null}
      {saved ? (
        <Banner tone="info" icon={<CloudUpload size={22} aria-hidden />}>
          {t("photo.saved")}
        </Banner>
      ) : null}
      {pending ? (
        <Section>
          <Row
            icon={<Camera aria-hidden />}
            title={t("photo.pending")}
            subtitle={refusal?.join(" ") ?? t("photo.pendingHint")}
            tone="tint"
            chevron
            onClick={() => setLooking(true)}
          />
        </Section>
      ) : (
        <Actions>
          <PhotoButton
            disabled={busy}
            onPhoto={(taken) => {
              clearRefusal();
              setSaved(false);
              keep(taken, "during");
              setLooking(true);
            }}
          />
        </Actions>
      )}

      <Sheet
        open={looking && pending !== undefined}
        title={t("photo.add")}
        onClose={close}
        closeLabel={t("common.close")}
      >
        {pending ? (
          <div className="mf-photo-sheet">
            <PhotoPreview photo={pending.photo} alt={t("photo.preview")} />
            <Segmented
              label={t("photo.moment")}
              options={PHASES.map((value) => ({ value, label: t(`photo.phases.${value}`) }))}
              value={pending.phase}
              onChange={(phase) => updateWoPhoto(pending.photo, { phase })}
            />
            <RefusalBanner lines={refusal} />
            <Actions>
              <Button
                disabled={locked || preparing}
                onClick={() => void save(pending.photo, pending.phase)}
              >
                {t("photo.keep")}
              </Button>
              <PhotoButton
                disabled={locked}
                label={t("photo.retake")}
                onPreparing={setPreparing}
                onPhoto={(taken) => {
                  clearRefusal();
                  keep(taken, pending.phase);
                }}
              />
              <Button
                variant="plain"
                disabled={locked || preparing}
                onClick={() => discard(pending.photo)}
              >
                {t("photo.delete")}
              </Button>
            </Actions>
          </div>
        ) : null}
      </Sheet>
    </>
  );
}
