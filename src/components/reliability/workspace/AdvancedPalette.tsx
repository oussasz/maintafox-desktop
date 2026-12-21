/** Left palette of the Advanced tools canvas: select, barrier (event tree), note and result blocks. */
import { Gauge, MousePointer2, ShieldCheck, Table2, Type } from "lucide-react";
import { useTranslation } from "react-i18next";

import { type PaletteEntry, ToolPalette } from "./WorkspacePalette";
import type { AdvancedTool } from "./advanced-doc";

export type AdvancedPaletteTool = "select" | "barrier" | "text" | "result" | "table";

const SELECT: PaletteEntry<AdvancedPaletteTool> = {
  tool: "select",
  icon: <MousePointer2 aria-hidden />,
};
const BARRIER: PaletteEntry<AdvancedPaletteTool> = {
  tool: "barrier",
  icon: <ShieldCheck aria-hidden />,
};
const BLOCKS: readonly PaletteEntry<AdvancedPaletteTool>[] = [
  { tool: "text", icon: <Type aria-hidden /> },
  { tool: "result", icon: <Gauge aria-hidden /> },
  { tool: "table", icon: <Table2 aria-hidden /> },
];

const GROUPS: Record<AdvancedTool, readonly (readonly PaletteEntry<AdvancedPaletteTool>[])[]> = {
  event_tree: [[SELECT], [BARRIER], BLOCKS],
  simulation: [[SELECT], BLOCKS],
};

export function AdvancedPalette({
  workspaceTool,
  tool,
  onTool,
  editable,
}: {
  /** The tool of the workspace on screen: simulation or event tree. */
  workspaceTool: AdvancedTool;
  tool: AdvancedPaletteTool;
  onTool: (t: AdvancedPaletteTool) => void;
  editable: boolean;
}) {
  const { t } = useTranslation("reliability");
  return (
    <ToolPalette
      groups={GROUPS[workspaceTool]}
      tool={tool}
      onTool={onTool}
      editable={editable}
      labelOf={(k) => t(`rams.workspace.adv.palette.${k}`)}
      hint="select"
    />
  );
}
