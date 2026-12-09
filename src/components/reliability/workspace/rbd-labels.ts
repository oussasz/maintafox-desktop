/** Business names of the diagram's elements (never ids), shared by the canvas and the grids. */
import type { TFunction } from "i18next";

import type { EquipmentLife, LifeSource } from "@/services/reliability-model-service";

import { type RbdDoc, type WsNode, voteSize } from "./rbd-doc";

/** Second line of a block: the law it takes, or what is missing. */
export function lawLabel(
  n: WsNode,
  doc: RbdDoc,
  equipment: readonly EquipmentLife[],
  t: TFunction<"reliability">,
  short = false,
): string {
  if (n.kind === "subsystem") {
    const target = doc.pages.find((p) => p.id === n.sub_page);
    return target ? target.name : t("rams.workspace.law.noPage");
  }
  return sourceLabel(n.source, equipment, t, short);
}

export function sourceLabel(
  s: LifeSource | null,
  equipment: readonly EquipmentLife[],
  t: TFunction<"reliability">,
  /** The grid's one-word form: the equipment is already named in the row. */
  short = false,
): string {
  if (!s) return t("rams.workspace.law.none");
  if (s.kind === "equipment_history") {
    const eq = equipment.find((e) => e.equipment_id === s.equipment_id);
    if (!eq) return t("rams.workspace.law.none");
    return short
      ? t("rams.workspace.law.equipmentShort")
      : t("rams.workspace.law.equipment", { code: eq.asset_code });
  }
  return short ? t(`rams.workspace.law.short.${s.kind}`) : t(`rams.workspace.law.${s.kind}`);
}

/** Name of any element in the wires grid: the block's name, "Entrée", "Sortie", "Vote 2 sur 3". */
export function nodeName(n: WsNode, doc: RbdDoc, t: TFunction<"reliability">): string {
  switch (n.kind) {
    case "input":
      return t("rams.workspace.kind.input");
    case "output":
      return t("rams.workspace.kind.output");
    case "vote":
      return t("rams.workspace.kind.voteNamed", { k: n.k ?? 1, n: voteSize(doc, n.id) });
    default:
      return n.label;
  }
}
