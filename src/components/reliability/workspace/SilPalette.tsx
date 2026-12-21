/** Left palette of the SIL canvas: select, a subsystem, a note and the result cards. */
import { Box, ChartLine, Gauge, MousePointer2, Table2, Type } from "lucide-react";
import { useTranslation } from "react-i18next";

import { type PaletteEntry, ToolPalette } from "./WorkspacePalette";

export type SilTool = "select" | "subsystem" | "text" | "result" | "curve" | "details";

const GROUPS: readonly (readonly PaletteEntry<SilTool>[])[] = [
  [{ tool: "select", icon: <MousePointer2 aria-hidden /> }],
  [{ tool: "subsystem", icon: <Box aria-hidden /> }],
  [
    { tool: "text", icon: <Type aria-hidden /> },
    { tool: "result", icon: <Gauge aria-hidden /> },
    { tool: "curve", icon: <ChartLine aria-hidden /> },
    { tool: "details", icon: <Table2 aria-hidden /> },
  ],
];

export function SilPalette({
  tool,
  onTool,
  editable,
}: {
  tool: SilTool;
  onTool: (t: SilTool) => void;
  editable: boolean;
}) {
  const { t } = useTranslation("reliability");
  return (
    <ToolPalette
      groups={GROUPS}
      tool={tool}
      onTool={onTool}
      editable={editable}
      labelOf={(k) => t(`rams.workspace.sil.palette.${k}`)}
      hint="select"
    />
  );
}
