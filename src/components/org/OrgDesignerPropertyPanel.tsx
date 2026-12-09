/**
 * OrgDesignerPropertyPanel — enterprise-style right property chrome.
 *
 * Desktop: docked next to the tree on the shared ResizableSplit (draggable line, width kept per
 * screen), collapsible. Collapsed or on narrow viewports the tree takes the full width.
 * Narrow viewports: tree stays full-width; inspector/audit open in a Sheet drawer.
 * Does not own node business logic — hosts NodeInspectorPanel + AuditTimeline.
 */

import { PanelRightClose, PanelRightOpen } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { ResizableSplit } from "@/components/layout/ResizableSplit";
import { AuditTimeline } from "@/components/org/AuditTimeline";
import { NodeInspectorPanel } from "@/components/org/NodeInspectorPanel";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useOrgDesignerStore } from "@/stores/org-designer-store";

const COLLAPSED_STORAGE_KEY = "org-designer-inspector-collapsed";
/** Match Tailwind `lg` — below this, use drawer instead of docked panel. */
const DESKTOP_QUERY = "(min-width: 1024px)";

function readStoredCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function PropertyPanelTabs({ readOnly }: { readOnly: boolean }) {
  const { t } = useTranslation("org");

  return (
    <Tabs defaultValue="inspector" className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      <div className="shrink-0 overflow-x-auto overscroll-x-contain border-b border-surface-border">
        <TabsList className="mx-2 mt-2 mb-0 inline-flex w-max min-w-0 justify-start gap-0.5 bg-muted p-1">
          <TabsTrigger value="inspector" className="shrink-0 px-3">
            {t("designer.inspectorTab")}
          </TabsTrigger>
          <TabsTrigger value="audit" className="shrink-0 px-3">
            {t("designer.auditTab")}
          </TabsTrigger>
        </TabsList>
      </div>
      <TabsContent
        value="inspector"
        className="mt-0 flex min-h-0 flex-1 flex-col overflow-hidden p-0 data-[state=inactive]:hidden"
      >
        <NodeInspectorPanel readOnly={readOnly} />
      </TabsContent>
      <TabsContent
        value="audit"
        className="mt-0 min-h-0 flex-1 overflow-y-auto p-0 data-[state=inactive]:hidden"
      >
        <AuditTimeline />
      </TabsContent>
    </Tabs>
  );
}

interface OrgDesignerPropertyPanelProps {
  readOnly: boolean;
  /** The tree: it is shown beside the inspector (docked) or alone (collapsed / narrow window). */
  tree: ReactNode;
}

export function OrgDesignerPropertyPanel({ readOnly, tree }: OrgDesignerPropertyPanelProps) {
  const { t } = useTranslation("org");
  const isDesktop = useMediaQuery(DESKTOP_QUERY, true);
  const selectedNodeId = useOrgDesignerStore((s) => s.selectedNodeId);

  const [collapsed, setCollapsed] = useState(readStoredCollapsed);
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem(COLLAPSED_STORAGE_KEY, collapsed ? "1" : "0");
    } catch {
      /* ignore quota */
    }
  }, [collapsed]);

  // On narrow viewports, open the drawer when a node is selected.
  useEffect(() => {
    if (!isDesktop && selectedNodeId != null) {
      setDrawerOpen(true);
    }
  }, [isDesktop, selectedNodeId]);

  const persistCollapse = useCallback((next: boolean) => {
    setCollapsed(next);
  }, []);

  if (!isDesktop) {
    return (
      <>
        {tree}
        <div className="flex w-10 shrink-0 flex-col items-center border-l border-surface-border bg-surface-1 py-2">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => setDrawerOpen(true)}
            title={t("designer.propertyPanel.open")}
            aria-label={t("designer.propertyPanel.open")}
          >
            <PanelRightOpen />
          </Button>
        </div>

        <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
          <SheetContent
            side="right"
            className="flex w-full flex-col gap-0 p-0 sm:max-w-[min(100vw,600px)]"
          >
            <SheetHeader className="space-y-1 border-b border-surface-border px-4 py-3 text-left">
              <SheetTitle className="text-sm font-semibold">
                {t("designer.propertyPanel.title")}
              </SheetTitle>
              <SheetDescription className="text-xs text-text-muted">
                {t("designer.propertyPanel.drawerDescription")}
              </SheetDescription>
            </SheetHeader>
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <PropertyPanelTabs readOnly={readOnly} />
            </div>
          </SheetContent>
        </Sheet>
      </>
    );
  }

  if (collapsed) {
    return (
      <>
        {tree}
        <div className="flex w-10 shrink-0 flex-col items-center border-l border-surface-border bg-surface-1 py-2">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => persistCollapse(false)}
            title={t("designer.propertyPanel.expand")}
            aria-label={t("designer.propertyPanel.expand")}
          >
            <PanelRightOpen />
          </Button>
        </div>
      </>
    );
  }

  return (
    <ResizableSplit
      storageKey="org.designer"
      defaultShare={0.62}
      minStart={420}
      minEnd={320}
      start={tree}
      end={
        <aside
          className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-0"
          aria-label={t("designer.propertyPanel.title")}
        >
          <div className="flex shrink-0 items-center justify-end gap-1 border-b border-surface-border/60 px-1 py-0.5">
            <Button
              type="button"
              variant="ghost"
              size="iconCompact"
              onClick={() => persistCollapse(true)}
              title={t("designer.propertyPanel.collapse")}
              aria-label={t("designer.propertyPanel.collapse")}
            >
              <PanelRightClose />
            </Button>
          </div>

          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <PropertyPanelTabs readOnly={readOnly} />
          </div>
        </aside>
      }
    />
  );
}
