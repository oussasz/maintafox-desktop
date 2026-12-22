/** Left palette of the RBD canvas: the tool in hand (select, block, wire, entry, exit, groups, text, chart). */
import {
  Boxes,
  Cable,
  GitMerge,
  LineChart,
  LogIn,
  LogOut,
  MousePointer2,
  RectangleHorizontal,
  SquareDashed,
  Type,
} from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";

export type Tool =
  | "select"
  | "block"
  | "connector"
  | "input"
  | "output"
  | "ccf"
  | "vote"
  | "subsystem"
  | "text"
  | "chart";

const GROUPS: readonly { tool: Tool; icon: ReactNode }[][] = [
  [{ tool: "select", icon: <MousePointer2 aria-hidden /> }],
  [
    { tool: "block", icon: <RectangleHorizontal aria-hidden /> },
    { tool: "connector", icon: <Cable aria-hidden /> },
    { tool: "input", icon: <LogIn aria-hidden /> },
    { tool: "output", icon: <LogOut aria-hidden /> },
  ],
  [
    { tool: "ccf", icon: <SquareDashed aria-hidden /> },
    { tool: "vote", icon: <GitMerge aria-hidden /> },
    { tool: "subsystem", icon: <Boxes aria-hidden /> },
  ],
  [
    { tool: "text", icon: <Type aria-hidden /> },
    { tool: "chart", icon: <LineChart aria-hidden /> },
  ],
];

export interface PaletteEntry<T extends string> {
  tool: T;
  icon: ReactNode;
}

/** The tool bar of a workspace canvas: groups of tools, the one in hand pressed. */
export function ToolPalette<T extends string>({
  groups,
  tool,
  onTool,
  editable,
  labelOf,
  hint,
  disabledOf,
}: {
  groups: readonly (readonly PaletteEntry<T>[])[];
  tool: T;
  onTool: (t: T) => void;
  editable: boolean;
  /** Name of a tool (tooltip and accessible name). */
  labelOf: (tool: T) => string;
  /** Tool that stays usable when the workspace is read-only. */
  hint?: T;
  /** A tool that cannot be used now (a card already on the canvas), whatever the mode. */
  disabledOf?: (tool: T) => boolean;
}) {
  const { t } = useTranslation("reliability");
  return (
    <nav
      aria-label={t("rams.workspace.palette.label")}
      className="flex w-f55 shrink-0 flex-col items-center gap-f3 overflow-y-auto border-r border-surface-border bg-surface-1 py-f13"
    >
      {groups.map((group, gi) => (
        <div key={group[0]?.tool} className="flex flex-col items-center gap-f3">
          {gi > 0 ? <span aria-hidden className="my-f5 h-px w-f21 bg-surface-border" /> : null}
          {group.map(({ tool: k, icon }) => {
            const on = tool === k;
            const disabled = (!editable && k !== hint) || (disabledOf?.(k) ?? false);
            return (
              <button
                key={k}
                type="button"
                aria-pressed={on}
                disabled={disabled}
                title={labelOf(k)}
                aria-label={labelOf(k)}
                onClick={() => onTool(k)}
                className={cn(
                  "inline-flex size-f34 items-center justify-center rounded-full text-text-secondary transition-colors [&_svg]:size-f21 [&_svg]:stroke-[1.6]",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  on
                    ? "bg-primary-bg text-tone-info-fg"
                    : "hover:bg-surface-2 hover:text-text-primary",
                  disabled && "opacity-40",
                )}
              >
                {icon}
              </button>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

export function WorkspacePalette({
  tool,
  onTool,
  editable,
}: {
  tool: Tool;
  onTool: (t: Tool) => void;
  editable: boolean;
}) {
  const { t } = useTranslation("reliability");
  return (
    <ToolPalette
      groups={GROUPS}
      tool={tool}
      onTool={onTool}
      editable={editable}
      labelOf={(k) => t(`rams.workspace.palette.${k}`)}
      hint="select"
    />
  );
}
