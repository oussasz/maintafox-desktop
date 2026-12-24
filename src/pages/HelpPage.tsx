import { BookOpen, HelpCircle } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import { SmartFilterBar } from "@/components/filters/SmartFilterBar";
import { GUIDED_TOURS } from "@/components/guidance/tour-list";
import { tourRequest } from "@/components/guidance/tour-request";
import { ModulePageShell } from "@/components/layout/ModulePageShell";
import { canSeeNavItem } from "@/components/layout/Sidebar";
import { Button } from "@/components/ui/button";
import { PanelHeader } from "@/components/ui/panel-header";
import { mfCard } from "@/design-system/tokens";
import { useModuleCapabilities } from "@/hooks/use-module-capabilities";
import { usePermissions } from "@/hooks/use-permissions";
import { isModuleCapabilityAllowed } from "@/lib/module-capability";
import { defaultNavItems } from "@/navigation/nav-registry";

import { HELP_GUIDES, type HelpGuide } from "./help/help-guides";

function stepKeys(guide: HelpGuide): string[] {
  return Array.from({ length: guide.steps }, (_, i) => `modules.${guide.id}.step${i + 1}`);
}

/**
 * In-app user guide, open to every signed-in user. A module's guide is listed (and linked) only
 * when the sidebar would show that module to this user: same right, same licence check.
 */
export function HelpPage() {
  const { t } = useTranslation("help");
  const { can } = usePermissions();
  const { capabilityMap } = useModuleCapabilities();
  const [query, setQuery] = useState("");

  const visibleGuides = useMemo(
    () =>
      HELP_GUIDES.filter((guide) => {
        if (guide.requiredPermission && !can(guide.requiredPermission)) return false;
        const item = guide.navKey ? defaultNavItems.find((i) => i.key === guide.navKey) : undefined;
        if (guide.navKey && !item) return false;
        if (!item) return true;
        return (
          canSeeNavItem(item, can) &&
          isModuleCapabilityAllowed(capabilityMap, item.requiredPermission)
        );
      }),
    [can, capabilityMap],
  );

  const needle = query.trim().toLowerCase();
  const guides = needle
    ? visibleGuides.filter((guide) =>
        [
          t(`modules.${guide.id}.title` as never),
          t(`modules.${guide.id}.purpose` as never),
          ...stepKeys(guide).map((k) => t(k as never)),
        ]
          .join(" ")
          .toLowerCase()
          .includes(needle),
      )
    : visibleGuides;

  return (
    <ModulePageShell
      icon={HelpCircle}
      title={t("page.title")}
      description={t("page.subtitle")}
      filterBar={
        <SmartFilterBar
          searchPlaceholder={t("page.searchPlaceholder")}
          searchValue={query}
          onSearchInputChange={setQuery}
          onSearchChange={setQuery}
          filters={[]}
          resultCount={guides.length}
          onReset={() => setQuery("")}
        />
      }
    >
      <div className="mx-auto flex max-w-5xl flex-col gap-f21">
        <section aria-labelledby="help-intro" className={mfCard.panel}>
          <PanelHeader
            titleId="help-intro"
            title={t("intro.title")}
            description={t("intro.body")}
          />
          <ol className="mt-f13 list-decimal space-y-f5 ps-f21 text-sm text-text-secondary">
            {[1, 2, 3, 4].map((n) => (
              <li key={n}>{t(`intro.step${n}` as never)}</li>
            ))}
          </ol>
        </section>

        <section aria-labelledby="help-modules" className="flex flex-col gap-f13">
          <PanelHeader
            titleId="help-modules"
            title={t("page.modulesTitle")}
            description={t("page.modulesHint")}
          />
          {guides.length === 0 ? (
            <p role="status" className="text-sm text-text-muted">
              {t("page.noResults")}
            </p>
          ) : (
            <div className="grid gap-f13 md:grid-cols-2">
              {guides.map((guide) => {
                const item = guide.navKey
                  ? defaultNavItems.find((i) => i.key === guide.navKey)
                  : undefined;
                const path = guide.path ?? item?.path;
                const tour = guide.path
                  ? undefined
                  : GUIDED_TOURS.find((x) => x.navKey === guide.navKey);
                return (
                  <article
                    key={guide.id}
                    data-testid={`help-guide-${guide.id}`}
                    className={`${mfCard.panel} flex flex-col gap-f8`}
                  >
                    <h3 className="flex items-center gap-f8 text-sm font-semibold text-text-primary">
                      <BookOpen className="size-f13 text-primary" aria-hidden />
                      {t(`modules.${guide.id}.title` as never)}
                    </h3>
                    <p className="text-sm text-text-secondary">
                      <span className="font-medium">{t("page.purposeLabel")} </span>
                      {t(`modules.${guide.id}.purpose` as never)}
                    </p>
                    <div>
                      <p className="text-sm font-medium text-text-secondary">
                        {t("page.stepsLabel")}
                      </p>
                      <ol className="mt-f5 list-decimal space-y-f3 ps-f21 text-sm text-text-secondary">
                        {stepKeys(guide).map((key) => (
                          <li key={key}>{t(key as never)}</li>
                        ))}
                      </ol>
                    </div>
                    {path ? (
                      <div className="mt-auto flex flex-wrap gap-f8">
                        <Button asChild variant="outline" size="sm">
                          <Link to={path}>{t("page.open")}</Link>
                        </Button>
                        {tour ? (
                          <Button asChild variant="ghost" size="sm">
                            <Link to={path} state={tourRequest(tour.id)}>
                              {t("page.tour")}
                            </Link>
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>
          )}
        </section>

        <section aria-labelledby="help-good" className={mfCard.panel}>
          <PanelHeader titleId="help-good" title={t("good.title")} />
          <dl className="mt-f13 space-y-f13 text-sm">
            {(
              [
                ["rolesTitle", "roles"],
                ["syncTitle", "sync"],
                ["docsTitle", "docs"],
              ] as const
            ).map(([titleKey, bodyKey]) => (
              <div key={bodyKey}>
                <dt className="font-medium text-text-primary">{t(`good.${titleKey}` as never)}</dt>
                <dd className="text-text-secondary">{t(`good.${bodyKey}` as never)}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
    </ModulePageShell>
  );
}
