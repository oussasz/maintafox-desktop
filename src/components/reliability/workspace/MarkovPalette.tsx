/** Left palette of the Markov canvas: select, link, the two kinds of state, note and result blocks. */
import { Cable, CircleCheck, CircleX, Gauge, MousePointer2, Table2, Type } from "lucide-react";
import { useTranslation } from "react-i18next";

import { type PaletteEntry, ToolPalette } from "./WorkspacePalette";

export type MarkovTool = "select" | "link" | "up" | "down" | "text" | "result" | "states";

const GROUPS: readonly (readonly PaletteEntry<MarkovTool>[])[] = [
  [{ tool: "select", icon: <MousePointer2 aria-hidden /> }],
  [
    { tool: "link", icon: <Cable aria-hidden /> },
    { tool: "up", icon: <CircleCheck aria-hidden /> },
    { tool: "down", icon: <CircleX aria-hidden /> },
  ],
  [
    { tool: "text", icon: <Type aria-hidden /> },
    { tool: "result", icon: <Gauge aria-hidden /> },
    { tool: "states", icon: <Table2 aria-hidden /> },
  ],
];

export function MarkovPalette({
  tool,
  onTool,
  editable,
}: {
  tool: MarkovTool;
  onTool: (t: MarkovTool) => void;
  editable: boolean;
}) {
  const { t } = useTranslation("reliability");
  return (
    <ToolPalette
      groups={GROUPS}
      tool={tool}
      onTool={onTool}
      editable={editable}
      labelOf={(k) => t(`rams.workspace.mk.palette.${k}`)}
      hint="select"
    />
  );
}
