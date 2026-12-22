import { Camera, CloudUpload } from "lucide-react";
import { useEffect, useState } from "react";

import {
  type WoAttachment,
  type WoAttachmentPhase,
  listWoAttachments,
  uploadWoAttachment,
} from "@/services/wo-closeout-service";

import { PhotoButton, PhotoPreview } from "../../components/PhotoButton";
import { useMobileT } from "../../i18n";
import { useBackStep } from "../../lib/back-steps";
import { formatDateTime } from "../../lib/format";
import type { Photo } from "../../lib/photo";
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
 * order, is the engine's answer.
 */
export function PhotosSection({
  woId,
  revision,
  run,
  busy,
  refusal,
  clearRefusal,
}: {
  woId: number;
  /** Changes each time the work order is read again. */
  revision: unknown;
  run: RunAction;
  busy: boolean;
  refusal: string[] | null;
  clearRefusal: () => void;
}) {
  const { t, language } = useMobileT();
  const [rows, setRows] = useState<WoAttachment[]>([]);
  const [error, setError] = useState<UserError | null>(null);
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [phase, setPhase] = useState<WoAttachmentPhase>("during");
  const [saved, setSaved] = useState(false);
  // Closing the sheet (a stray swipe, Back) keeps the photo: it is deleted only on request.
  const [looking, setLooking] = useState(false);
  const close = () => setLooking(false);
  useBackStep(looking, close);
  // While a retake is made ready, the old photo is neither added nor deleted.
  const [preparing, setPreparing] = useState(false);
  const discard = () => {
    setPhoto(null);
    setLooking(false);
  };

  useEffect(() => {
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
  }, [woId, revision]);

  const save = async (taken: Photo) => {
    const ok = await run("exec.photo", async () => {
      await uploadWoAttachment({
        woId,
        fileName: taken.fileName,
        fileBytes: taken.bytes,
        mimeType: taken.mimeType,
        phase,
      });
    });
    if (ok) {
      setSaved(true);
      discard();
    }
  };

  return (
    <>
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
      {error ? <ErrorBanner error={error} /> : null}
      {saved ? (
        <Banner tone="info" icon={<CloudUpload size={22} aria-hidden />}>
          {t("photo.saved")}
        </Banner>
      ) : null}
      {photo ? (
        <Section>
          <Row
            icon={<Camera aria-hidden />}
            title={t("photo.pending")}
            subtitle={t("photo.pendingHint")}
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
              setPhase("during");
              setPhoto(taken);
              setLooking(true);
            }}
          />
        </Actions>
      )}

      <Sheet
        open={looking && photo !== null}
        title={t("photo.add")}
        onClose={close}
        closeLabel={t("common.close")}
      >
        {photo ? (
          <div className="mf-photo-sheet">
            <PhotoPreview photo={photo} alt={t("photo.preview")} />
            <Segmented
              label={t("photo.moment")}
              options={PHASES.map((value) => ({ value, label: t(`photo.phases.${value}`) }))}
              value={phase}
              onChange={setPhase}
            />
            <RefusalBanner lines={refusal} />
            <Actions>
              <Button disabled={busy || preparing} onClick={() => void save(photo)}>
                {t("photo.keep")}
              </Button>
              <PhotoButton
                disabled={busy}
                label={t("photo.retake")}
                onPreparing={setPreparing}
                onPhoto={(taken) => {
                  clearRefusal();
                  setPhoto(taken);
                }}
              />
              <Button variant="plain" disabled={busy || preparing} onClick={discard}>
                {t("photo.delete")}
              </Button>
            </Actions>
          </div>
        ) : null}
      </Sheet>
    </>
  );
}
