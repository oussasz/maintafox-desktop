import { KeyRound } from "lucide-react";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { mfAlert, mfAuth } from "@/design-system/tokens";
import { describeAppError } from "@/lib/app-error";
import { recoverDatabaseKey } from "@/services/database-security-service";

interface DatabaseRecoveryScreenProps {
  /** Backend reason (why the key could not be used). */
  reason: string;
}

/**
 * Shown at startup when the encrypted database exists but its key is missing from the OS
 * credential store (or is wrong). The recovery key is verified against the database by the backend,
 * which then restarts the app. No data is created or overwritten on this screen.
 */
export function DatabaseRecoveryScreen({ reason }: DatabaseRecoveryScreenProps) {
  const { t } = useTranslation("shell");
  const [recoveryKey, setRecoveryKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!recoveryKey.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await recoverDatabaseKey(recoveryKey);
      // On success the backend restarts the application.
    } catch (err) {
      setError(describeAppError(err).title);
      setBusy(false);
    }
  };

  return (
    <div className={mfAuth.startupShell}>
      <KeyRound className="size-f34 text-primary" aria-hidden />
      <p className="text-title font-semibold text-text-primary">{t("startup.dbRecovery.title")}</p>
      <p className="max-w-md text-sm text-text-secondary">{t("startup.dbRecovery.body")}</p>
      <p className="max-w-md text-xs text-text-muted">{reason}</p>
      <form
        className="flex w-full max-w-md flex-col gap-f13"
        onSubmit={(e) => void handleSubmit(e)}
      >
        <Label htmlFor="db-recovery-key" className="text-left">
          {t("startup.dbRecovery.label")}
        </Label>
        <Textarea
          id="db-recovery-key"
          className="font-code"
          value={recoveryKey}
          onChange={(e) => setRecoveryKey(e.target.value)}
          placeholder="XXXX-XXXX-XXXX-…"
          autoComplete="off"
          spellCheck={false}
          disabled={busy}
          aria-invalid={error != null}
          aria-describedby={error ? "db-recovery-error" : undefined}
        />
        {error ? (
          <p id="db-recovery-error" role="alert" className={`${mfAlert.danger} text-left`}>
            {error}
          </p>
        ) : null}
        <Button type="submit" loading={busy} disabled={!recoveryKey.trim()}>
          {t("startup.dbRecovery.submit")}
        </Button>
      </form>
      <p className="max-w-md text-xs text-text-muted">{t("startup.dbRecovery.help")}</p>
    </div>
  );
}
