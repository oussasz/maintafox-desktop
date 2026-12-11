/** Left palette of the fault-tree canvas: select, link, events and gates, note and result blocks. */
import {
  Ban,
  Cable,
  CircleDot,
  Combine,
  Gauge,
  GitMerge,
  Hash,
  ListOrdered,
  MousePointer2,
  Table2,
  Type,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import type { FtTool } from "./FtCanvas";
import { type PaletteEntry, ToolPalette } from "./WorkspacePalette";

const GROUPS: readonly (readonly PaletteEntry<FtTool>[])[] = [
  [{ tool: "select", icon: <MousePointer2 aria-hidden /> }],
  [
    { tool: "link", icon: <Cable aria-hidden /> },
    { tool: "basic", icon: <CircleDot aria-hidden /> },
    { tool: "or", icon: <GitMerge aria-hidden /> },
    { tool: "and", icon: <Combine aria-hidden /> },
    { tool: "vote", icon: <Hash aria-hidden /> },
    { tool: "inhibit", icon: <Ban aria-hidden /> },
  ],
  [
    { tool: "text", icon: <Type aria-hidden /> },
    { tool: "result", icon: <Gauge aria-hidden /> },
    { tool: "cutsets", icon: <ListOrdered aria-hidden /> },
    { tool: "importance", icon: <Table2 aria-hidden /> },
  ],
];

export function FtPalette({
  tool,
  onTool,
  editable,
}: {
  tool: FtTool;
  onTool: (t: FtTool) => void;
  editable: boolean;
}) {
  const { t } = useTranslation("reliability");
  return (
    <ToolPalette
      groups={GROUPS}
      tool={tool}
      onTool={onTool}
      editable={editable}
      labelOf={(k) => t(`rams.workspace.ft.palette.${k}`)}
      hint="select"
    />
  );
}
