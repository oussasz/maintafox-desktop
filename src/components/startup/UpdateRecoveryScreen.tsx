import { History } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { UpdateProgress } from "@/components/updates/UpdateProgress";
import { mfAlert, mfAuth } from "@/design-system/tokens";
import { useLocaleStore } from "@/stores/locale-store";
import { useUpdaterStore } from "@/stores/updater-store";

interface UpdateRecoveryScreenProps {
  /** The version to reinstall (the one this device ran before the update). */
  fromVersion: string;
  /** The version that could not update the database (the one running now). */
  toVersion: string;
  /** Technical reason (migration error). */
  reason: string;
  /**
   * Why the backup taken before the update was not put back (it could not be verified). Then
   * nothing is offered: reinstalling the previous version could not open the data.
   */
  backupRefusal?: string | null;
}

/**
 * Shown at startup when the version installed by an in-app update could not update the database
 * (master plan Phase 5.5). The backend has already staged the backup taken just before the update;
 * reinstalling the previous version puts it back. Nothing is changed until the user acts. When
 * that backup could not be verified (missing, no checksum, changed), it was not staged and the
 * screen offers nothing: keep the PC as it is and contact support.
 */
export function UpdateRecoveryScreen({
  fromVersion,
  toVersion,
  reason,
  backupRefusal = null,
}: UpdateRecoveryScreenProps) {
  const { t } = useTranslation("shell");
  const phase = useUpdaterStore((s) => s.phase);
  const downloadedBytes = useUpdaterStore((s) => s.downloadedBytes);
  const totalBytes = useUpdaterStore((s) => s.totalBytes);
  const refusal = useUpdaterStore((s) => s.refusal);
  const error = useUpdaterStore((s) => s.error);
  const allowedVersion = useUpdaterStore((s) =>
    s.refusal?.code === "rollback_refused" ? (s.journal?.rollback_allowed_version ?? null) : null,
  );
  const reinstallPrevious = useUpdaterStore((s) => s.reinstallPrevious);
  const locale = useLocaleStore((s) => s.activeLocale);

  const busy = phase !== "idle";
  // The server refused the rollback (refusal status, nothing offered, another version): keep the
  // PC as it is and contact the vendor; nothing else is tried. Other refusals: plain advice.
  const failureText = refusal
    ? refusal.code === "rollback_refused"
      ? t("updates.recovery.refused", { from: fromVersion })
      : t("updates.recovery.unavailable")
    : error
      ? t("updates.recovery.error", { from: fromVersion })
      : null;

  return (
    <div className={mfAuth.startupShell}>
      <History className="size-f34 text-primary" aria-hidden />
      <p className="text-title font-semibold text-text-primary">{t("updates.recovery.title")}</p>
      <p className="max-w-md text-sm text-text-secondary">
        {backupRefusal
          ? t("updates.recovery.bodyBackupUnverified", { to: toVersion })
          : t("updates.recovery.body", { to: toVersion })}
      </p>
      {backupRefusal ? (
        <p role="alert" className={`${mfAlert.danger} max-w-md font-medium`}>
          {t("updates.recovery.backupUnverified", { from: fromVersion })}
        </p>
      ) : (
        <p className="max-w-md text-sm font-medium text-text-primary">
          {t("updates.recovery.action", { from: fromVersion })}
        </p>
      )}

      <div className="flex w-full max-w-md flex-col gap-f13">
        {backupRefusal ? null : busy ? (
          <div className="text-left">
            <UpdateProgress
              phase={phase}
              downloadedBytes={downloadedBytes}
              totalBytes={totalBytes}
            />
          </div>
        ) : (
          <Button onClick={() => void reinstallPrevious(locale, fromVersion)}>
            {t("updates.recovery.reinstall", { from: fromVersion })}
          </Button>
        )}

        {failureText && !busy ? (
          <div role="alert" className={`${mfAlert.danger} text-left`}>
            <p>{failureText}</p>
            {allowedVersion ? (
              // Information for support only: this version is never installed automatically.
              <p className="mt-f5 text-text-secondary">
                {t("updates.recovery.allowedVersion", { version: allowedVersion })}
              </p>
            ) : null}
            {error ? (
              <p className="mt-f5 text-xs text-text-muted">
                {t("updates.error.detail", { detail: error })}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>

      {reason || backupRefusal ? (
        <details className="max-w-md text-left text-xs text-text-muted">
          <summary className="cursor-pointer select-none">
            {t("updates.recovery.technical")}
          </summary>
          {reason ? (
            <p className="mt-f5 whitespace-pre-wrap break-words font-code">{reason}</p>
          ) : null}
          {backupRefusal ? (
            <p className="mt-f5 whitespace-pre-wrap break-words font-code">{backupRefusal}</p>
          ) : null}
        </details>
      ) : null}
    </div>
  );
}
