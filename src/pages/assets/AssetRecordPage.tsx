/**
 * AssetRecordPage.tsx
 *
 * `/equipment/:assetId` — the asset record as a full page. The open section is the `?section=`
 * value, so back / forward and shared links land on it. The forms the record raises (edit, work
 * order, request) are mounted here, like on the registry.
 */

import { ArrowLeft } from "lucide-react";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";

import { AssetEditForm } from "@/components/assets/AssetEditForm";
import { AssetRecord, type AssetSection, parseAssetSection } from "@/components/assets/AssetRecord";
import { DiFormDialog } from "@/components/di/DiFormDialog";
import { hasScreenToReturnTo } from "@/components/ui/back-to-origin-button";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/data-state";
import { WoFormDialog } from "@/components/wo/WoFormDialog";
import { type AssetRecordNavState, assetRecordPath } from "@/lib/asset-record-path";

export function AssetRecordPage() {
  const { t } = useTranslation("equipment");
  const navigate = useNavigate();
  const location = useLocation();
  const { assetId: rawId } = useParams<{ assetId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();

  const id = Number(rawId);
  const section = parseAssetSection(searchParams.get("section"));
  // From the registry (or another record) the back button names the registry; from another
  // screen it is "Retour" to that screen.
  const fromList = (location.state as AssetRecordNavState | null)?.fromList === true;
  const cameFromOtherScreen = !fromList && hasScreenToReturnTo();

  const onSectionChange = useCallback(
    (next: AssetSection) => {
      setSearchParams(
        (prev) => {
          const params = new URLSearchParams(prev);
          if (next === "overview") params.delete("section");
          else params.set("section", next);
          return params;
        },
        { state: location.state },
      );
    },
    [setSearchParams, location.state],
  );

  // "Équipements" always opens the registry: a step back could land on an earlier section or
  // another record opened from this one.
  const backToRegistry = useCallback(() => void navigate("/equipment"), [navigate]);

  if (!Number.isInteger(id) || id <= 0) {
    return (
      <div className="flex flex-col items-start gap-f13 p-f21">
        <Button variant="outline" className="gap-f8 rounded-full" onClick={backToRegistry}>
          <ArrowLeft aria-hidden />
          {t("record.back")}
        </Button>
        <ErrorState title={t("record.invalidId")} error={null} />
      </div>
    );
  }

  return (
    <>
      <AssetRecord
        assetId={id}
        section={section}
        onSectionChange={onSectionChange}
        onBack={backToRegistry}
        {...(cameFromOtherScreen ? { onBackToOrigin: () => void navigate(-1) } : {})}
        onOpenAsset={(childId) =>
          void navigate(assetRecordPath(childId), {
            state: { fromList: true } satisfies AssetRecordNavState,
          })
        }
      />
      <AssetEditForm />
      <WoFormDialog />
      <DiFormDialog />
    </>
  );
}
