/**
 * Reliability (RAMS) launcher: one tile per sub-module (icon, name, one line), like the module
 * launcher of a GRIF suite. Each sub-module is its own application with its own entry in the
 * side menu: "Données & indicateurs" and one per analysis method.
 */
import { Activity, ClipboardCheck, FolderOpen, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Navigate, useNavigate, useSearchParams } from "react-router-dom";

import { ModulePageShell } from "@/components/layout/ModulePageShell";
import { RAMS_DATA_ICON, RAMS_MODULE_ICON } from "@/components/reliability/RamsModuleIcons";
import { RAMS_METHODS, RAMS_PATH, newStudyHref } from "@/components/reliability/rams-nav";
import { idParam } from "@/lib/list-links";

export function RamsHomePage() {
  const [params] = useSearchParams();
  // Former address of the asset record ("Analyse de fiabilité"): the equipment now goes to the
  // guided new-study flow.
  const handed = idParam(params.get("equipment"));
  if (handed != null) return <Navigate to={newStudyHref({ equipmentId: handed })} replace />;
  return <RamsLauncher />;
}

function RamsLauncher() {
  const { t } = useTranslation("reliability");
  const navigate = useNavigate();
  const tiles: { key: string; icon: LucideIcon; title: string; line: string; to: string }[] = [
    {
      key: "data",
      icon: RAMS_DATA_ICON,
      title: t("rams.modules.data.title"),
      line: t("rams.modules.data.line"),
      to: RAMS_PATH.indicators,
    },
    ...RAMS_METHODS.map((m) => ({
      key: m.key,
      icon: RAMS_MODULE_ICON[m.key],
      title: t(`rams.methods.${m.key}.title`),
      line: t(`rams.methods.${m.key}.question`),
      to: RAMS_PATH.module(m.key),
    })),
  ];
  return (
    <ModulePageShell icon={Activity} title={t("rams.title")} description={t("rams.home.subtitle")}>
      <nav aria-label={t("rams.home.modulesLabel")}>
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-4">
          {tiles.map((tile) => {
            const Icon = tile.icon;
            return (
              <li key={tile.key}>
                <button
                  type="button"
                  data-testid={`rams-tile-${tile.key}`}
                  onClick={() => navigate(tile.to)}
                  className="group flex h-full w-full flex-col items-center gap-3 rounded-xl border border-surface-border bg-surface-1 px-4 py-6 text-center transition-colors hover:border-primary hover:bg-primary-bg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="inline-flex h-16 w-16 items-center justify-center rounded-2xl bg-primary-bg text-primary group-hover:bg-primary group-hover:text-white">
                    <Icon className="h-8 w-8" aria-hidden />
                  </span>
                  <span className="text-base font-semibold text-text-primary">{tile.title}</span>
                  <span className="text-sm text-text-secondary">{tile.line}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </nav>
      <div className="mt-6 flex flex-wrap gap-4 border-t border-surface-border pt-4 text-sm">
        <button
          type="button"
          className="inline-flex items-center gap-2 text-primary hover:underline"
          onClick={() => navigate(RAMS_PATH.studies)}
        >
          <FolderOpen className="h-4 w-4" aria-hidden />
          {t("rams.module.allStudies")}
        </button>
        <button
          type="button"
          className="inline-flex items-center gap-2 text-primary hover:underline"
          onClick={() => navigate("/inspections?tab=signals")}
        >
          <ClipboardCheck className="h-4 w-4" aria-hidden />
          {t("rams.home.signals.title")}
        </button>
      </div>
    </ModulePageShell>
  );
}
