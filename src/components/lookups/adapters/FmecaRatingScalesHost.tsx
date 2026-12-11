/**
 * Échelles AMDEC — the plant's FMECA rating grids (severity, occurrence, detection, criticality
 * zones), kept in Données de référence (SYSTEM lists `RELIABILITY.FMECA_*`: scores and zone codes
 * fixed by Maintafox). The plant edits the definitions (FR / EN), the RCM consequence class, the
 * occurrence thresholds and whether a detection level is hidden. Who may edit is unchanged:
 * the reliability manage right (`ram.manage`). Every FMECA study of the plant reads these grids.
 */
import { Pencil } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { RatingScalesDialog } from "@/components/reliability/study/RatingScalesDialog";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { PanelHeader } from "@/components/ui/panel-header";
import { mfEntityForm } from "@/design-system/tokens";
import { usePermissions } from "@/hooks/use-permissions";
import { cn } from "@/lib/utils";
import {
  type RatingScales,
  getReliabilityRatingScales,
} from "@/services/reliability-model-service";
import { P } from "@shared/rbac/permissions.generated";

const KINDS = ["severity", "occurrence", "detection"] as const;

export function FmecaRatingScalesHost() {
  const { t, i18n } = useTranslation("reliability");
  const { can } = usePermissions();
  const canEdit = can(P.RAM_MANAGE);
  const [scales, setScales] = useState<RatingScales | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const fr = (i18n.resolvedLanguage ?? i18n.language ?? "fr").toLowerCase().startsWith("fr");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setScales(await getReliabilityRatingScales());
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (error != null)
    return (
      <ErrorState
        error={error}
        title={t("rams.scales.loadError")}
        onRetry={() => void load()}
        retrying={loading}
      />
    );
  if (scales == null) return <LoadingState />;

  return (
    <div className="space-y-f13 p-f13">
      <PanelHeader
        title={t("rams.scales.title")}
        description={
          <>
            {t("rams.scales.hostHint")}
            <span className="mt-f5 block text-xs text-text-muted">
              {canEdit ? t("rams.scales.whoEdits") : t("rams.scales.readOnly")}
            </span>
          </>
        }
        actions={
          <Button variant="outline" onClick={() => setOpen(true)}>
            <Pencil aria-hidden />
            {canEdit ? t("rams.scales.edit") : t("rams.scales.view")}
          </Button>
        }
      />
      {scales.review ? (
        <p
          role="alert"
          className="rounded-tile border border-tone-attention-border bg-tone-attention-bg px-f13 py-f8 text-sm text-tone-attention-fg"
        >
          {t("rams.scales.reviewFormerUnreadable")}
        </p>
      ) : null}
      <div className="grid gap-f13 md:grid-cols-3">
        {KINDS.map((k) => (
          <section key={k} className="rounded-tile border border-surface-border p-f13">
            <h3 className={cn(mfEntityForm.sectionTitle, "mb-f8")}>{t(`rams.fmeca.${k}`)}</h3>
            <ol className="space-y-f5 text-xs text-text-secondary">
              {[...scales[k]]
                .sort((a, b) => b.score - a.score)
                .map((l) => (
                  <li key={l.score} className="flex gap-f8">
                    <span className="w-f21 shrink-0 font-mono text-text-primary">{l.score}</span>
                    <span>{fr ? l.label_fr : l.label_en}</span>
                  </li>
                ))}
            </ol>
          </section>
        ))}
      </div>
      <RatingScalesDialog
        open={open}
        onOpenChange={setOpen}
        scales={scales}
        editable={canEdit}
        onSaved={() => void load()}
      />
    </div>
  );
}
