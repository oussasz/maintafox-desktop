import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { RailBrand } from "@/components/branding/RailBrand";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Label } from "@/components/ui/label";
import { SettingsPanel } from "@/components/ui/settings-panel";
import { Switch } from "@/components/ui/switch";
import { appErrorReason } from "@/lib/app-error";
import { COMPANY_LOGO_TYPES, CompanyLogoError, prepareCompanyLogo } from "@/lib/company-logo-image";
import { type CompanyLogo, setCompanyLogo } from "@/services/company-logo-service";
import { useCompanyLogoStore } from "@/store/company-logo-store";

interface CompanyLogoSettingsPanelProps {
  onToast: (msg: {
    title: string;
    description?: string;
    variant?: "default" | "destructive" | "success";
  }) => void;
}

/**
 * The company's own logo at the top of the side menu (Settings › General, `adm.settings`). The
 * preview is the menu's own component on the menu's own colour; nothing changes before "Save".
 */
export function CompanyLogoSettingsPanel({ onToast }: CompanyLogoSettingsPanelProps) {
  const { t } = useTranslation("settings");
  const stored = useCompanyLogoStore((s) => s.logo);
  const companyName = useCompanyLogoStore((s) => s.companyName);
  const refresh = useCompanyLogoStore((s) => s.refresh);
  const loadCompanyName = useCompanyLogoStore((s) => s.loadCompanyName);
  /** The change being prepared; null: what is stored is shown. */
  const [draft, setDraft] = useState<CompanyLogo | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void refresh();
    void loadCompanyName();
  }, [refresh, loadCompanyName]);

  const shown = draft ?? stored ?? null;

  const choose = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      setDraft(await prepareCompanyLogo(file));
    } catch (err) {
      const reason = err instanceof CompanyLogoError ? err.reason : "unreadable";
      onToast({
        title: t("companyLogo.refusedTitle"),
        description: t(`companyLogo.refused.${reason}`),
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  };

  const save = async (logo: CompanyLogo | null) => {
    setBusy(true);
    try {
      await setCompanyLogo(logo);
      setDraft(null);
      await refresh();
      onToast({
        title: t(logo ? "companyLogo.saved" : "companyLogo.removed"),
        variant: "success",
      });
    } catch (err) {
      onToast({
        title: t("companyLogo.saveError"),
        description: appErrorReason(err),
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsPanel
      title={t("companyLogo.title")}
      description={t("companyLogo.description")}
      data-testid="company-logo-settings"
    >
      <div className="flex flex-wrap items-center gap-f21">
        <div className="w-rail shrink-0 overflow-hidden rounded-card bg-frame py-f13 text-white">
          <RailBrand logo={shown} companyName={companyName} expanded />
        </div>
        {shown ? (
          <div className="space-y-f13">
            <div className="flex items-center gap-f13">
              <Switch
                id="company-logo-name"
                checked={shown.showName && companyName !== null}
                disabled={busy || companyName === null}
                onCheckedChange={(showName) => setDraft({ ...shown, showName })}
              />
              <Label htmlFor="company-logo-name">{t("companyLogo.showName")}</Label>
            </div>
            <div className="flex items-center gap-f13">
              <Switch
                id="company-logo-plate"
                checked={shown.whitePlate}
                disabled={busy}
                onCheckedChange={(whitePlate) => setDraft({ ...shown, whitePlate })}
              />
              <Label htmlFor="company-logo-plate">{t("companyLogo.whitePlate")}</Label>
            </div>
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-f8">
        <input
          ref={fileRef}
          type="file"
          accept={COMPANY_LOGO_TYPES.join(",")}
          className="hidden"
          aria-label={t("companyLogo.choose")}
          onChange={(e) => {
            const file = e.target.files?.[0];
            // Emptied so that the same file can be chosen again.
            e.target.value = "";
            void choose(file);
          }}
        />
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() => fileRef.current?.click()}
        >
          {t(shown ? "companyLogo.replace" : "companyLogo.choose")}
        </Button>
        {draft ? (
          <>
            <Button type="button" loading={busy} onClick={() => void save(draft)}>
              {t("companyLogo.save")}
            </Button>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => setDraft(null)}>
              {t("companyLogo.cancel")}
            </Button>
          </>
        ) : stored ? (
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={() => setConfirmRemove(true)}
          >
            {t("companyLogo.remove")}
          </Button>
        ) : null}
        <span className="text-xs text-text-muted">{t("companyLogo.formats")}</span>
      </div>

      <ConfirmDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title={t("companyLogo.removeConfirmTitle")}
        description={t("companyLogo.removeConfirmBody")}
        confirmLabel={t("companyLogo.remove")}
        destructive
        onConfirm={async () => {
          await save(null);
        }}
      />
    </SettingsPanel>
  );
}
