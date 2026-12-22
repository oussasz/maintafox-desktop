import { checkPermissions } from "@tauri-apps/plugin-barcode-scanner";
import { Camera } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useMobileT } from "../i18n";
import { type Photo, preparePhoto } from "../lib/photo";
import { Banner, Button } from "../ui/kit";

/**
 * One large button that opens the phone's camera. The photo is handed over ready to be stored; it
 * is never taken from, or added to, the phone's gallery.
 */
export function PhotoButton({
  disabled = false,
  label,
  onPhoto,
  onPreparing,
}: {
  disabled?: boolean;
  /** "Take a photo" unless said otherwise. */
  label?: string;
  onPhoto: (photo: Photo) => void;
  /** True while the camera's file is being made ready. */
  onPreparing?: (preparing: boolean) => void;
}) {
  const { t } = useMobileT();
  const input = useRef<HTMLInputElement>(null);
  const [preparing, setPreparing] = useState(false);
  const [failed, setFailed] = useState(false);
  const [refused, setRefused] = useState(false);

  /** A refused camera closes with no file and no error: ask the phone why. */
  const explain = (refusedWhen: (state: string) => boolean) => {
    checkPermissions()
      .then((state) => setRefused(refusedWhen(state)))
      .catch((err: unknown) => console.warn("[maintafox-mobile] camera permission", err));
  };
  const explainRef = useRef(explain);
  explainRef.current = explain;

  useEffect(() => {
    const field = input.current;
    if (!field) return;
    const onCancel = () => explainRef.current((state) => state !== "granted");
    field.addEventListener("cancel", onCancel);
    return () => field.removeEventListener("cancel", onCancel);
  }, []);

  const take = async (file: File) => {
    setPreparing(true);
    onPreparing?.(true);
    setFailed(false);
    setRefused(false);
    try {
      onPhoto(await preparePhoto(file));
    } catch (err) {
      console.warn("[maintafox-mobile] photo not read", err);
      setFailed(true);
    } finally {
      setPreparing(false);
      onPreparing?.(false);
    }
  };

  return (
    <>
      <input
        ref={input}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        data-testid="photo-input"
        onChange={(e) => {
          const file = e.target.files?.[0];
          // The same file name can come twice from the camera.
          e.target.value = "";
          if (file) void take(file);
        }}
      />
      {failed ? (
        <Banner tone="danger" alert>
          {t("photo.failed")}
        </Banner>
      ) : null}
      {refused ? (
        <Banner tone="warning" alert>
          {t("photo.cameraRefused")}
        </Banner>
      ) : null}
      <Button
        variant="tinted"
        disabled={disabled || preparing}
        onClick={() => {
          input.current?.click();
          // Refused for good: the phone no longer even asks.
          explain((state) => state === "denied");
        }}
      >
        <Camera size={20} aria-hidden />
        {preparing ? t("photo.preparing") : (label ?? t("photo.take"))}
      </Button>
    </>
  );
}

/** The photo just taken, shown before it is kept. */
export function PhotoPreview({ photo, alt }: { photo: Photo; alt: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const next = URL.createObjectURL(photo.blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [photo]);
  return url ? <img className="mf-photo" src={url} alt={alt} /> : null;
}
