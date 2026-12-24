/**
 * Shown in place of a picker whose list the user may not read: names the missing right instead of
 * an empty list that would read "there is nothing to choose". When the list belongs to a module that
 * is not in the licence, it names the module: no right would open it.
 */
import { Lock } from "lucide-react";
import { useTranslation } from "react-i18next";

import { LicenceModuleOffNote } from "@/components/ui/licence-module-off-note";
import { type ReadableList, useListModuleOff, usePermissionsLoading } from "@/lib/list-access";
import { cn } from "@/lib/utils";

export function ListAccessNote({ list, className }: { list: ReadableList; className?: string }) {
  const { t } = useTranslation("common");
  const moduleOff = useListModuleOff(list);
  // Rights not known yet: say nothing rather than a restriction that may not apply.
  if (usePermissionsLoading()) return null;
  if (moduleOff)
    return <LicenceModuleOffNote permission={moduleOff} {...(className ? { className } : {})} />;
  return (
    <p
      role="note"
      data-testid={`list-access-${list}`}
      className={cn("flex items-start gap-1.5 text-xs text-text-muted", className)}
    >
      <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
      <span>{t(`listAccess.${list}`)}</span>
    </p>
  );
}
