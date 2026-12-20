/** Left palette of the Petri canvas: select, note, and the two result cards (the net is generated). */
import { Gauge, ListChecks, MousePointer2, Type } from "lucide-react";
import { useTranslation } from "react-i18next";

import { type PaletteEntry, ToolPalette } from "./WorkspacePalette";

export type PetriTool = "select" | "text" | "result" | "details";

const GROUPS: readonly (readonly PaletteEntry<PetriTool>[])[] = [
  [{ tool: "select", icon: <MousePointer2 aria-hidden /> }],
  [
    { tool: "text", icon: <Type aria-hidden /> },
    { tool: "result", icon: <Gauge aria-hidden /> },
    { tool: "details", icon: <ListChecks aria-hidden /> },
  ],
];

export function PetriPalette({
  tool,
  onTool,
  editable,
}: {
  tool: PetriTool;
  onTool: (t: PetriTool) => void;
  editable: boolean;
}) {
  const { t } = useTranslation("reliability");
  return (
    <ToolPalette
      groups={GROUPS}
      tool={tool}
      onTool={onTool}
      editable={editable}
      labelOf={(k) => t(`rams.workspace.pt.palette.${k}`)}
      hint="select"
    />
  );
}
