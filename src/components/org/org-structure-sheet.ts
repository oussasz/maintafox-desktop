/** The printed organisation structure (A4): one row per unit, indented by level. */

import { orgNodeStatusLabel } from "@/components/org/org-display";
import { type PrintableSheet, docTable, docTitle, esc } from "@/export/templates/document-page";
import { visibleOrgCode } from "@/lib/display";
import { formatDateTime, formatNumber } from "@/utils/formatters";
import type { OrgDesignerNodeRow } from "@shared/ipc-types";

/** Indent per level, in px. */
const INDENT_PX = 16;

export function buildOrgSheet(
  nodes: OrgDesignerNodeRow[],
  t: Parameters<typeof orgNodeStatusLabel>[0],
  locale: string,
  now: Date = new Date(),
): PrintableSheet {
  const title = t("export.printTitle");
  const date = formatDateTime(now, locale);
  const table = docTable(
    [
      { label: t("export.columns.name") },
      { label: t("export.columns.code"), width: "14%" },
      { label: t("export.columns.level"), width: "16%" },
      { label: t("export.columns.status"), width: "10%" },
      { label: t("export.columns.subUnits"), kind: "num", width: "12%" },
      { label: t("export.columns.responsibilities"), kind: "num", width: "15%" },
    ],
    nodes.map((n) => [
      `<span style="display:block;padding-left:${n.depth * INDENT_PX}px">${esc(n.name)}</span>`,
      esc(visibleOrgCode(n.code)),
      esc(n.node_type_label),
      esc(orgNodeStatusLabel(t, n.status)),
      esc(formatNumber(n.child_count, locale)),
      esc(formatNumber(n.active_responsibility_count, locale)),
    ]),
  );
  return { lang: locale, title, number: "", date, body: `${docTitle({ title, date })}${table}` };
}
