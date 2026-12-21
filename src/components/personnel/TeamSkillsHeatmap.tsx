/**
 * People × skills coverage heatmap for a crew (read-only), on the shared chart system: covered in
 * the series colour, expired in the attention colour, missing left blank; the same cells as a table.
 */

import { Grid3x3 } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { ChartCard, DV, Heatmap } from "@/components/dataviz";
import { useWidth } from "@/components/dataviz/primitives";
import {
  heatmapLayout,
  heatmapNameRoom,
  heatmapRowLabel,
  uniqueLabels,
} from "@/components/personnel/heatmap-labels";
import { EmptyState } from "@/components/ui/empty-state";
import { formatPersonLabel } from "@/lib/display";
import type { SkillMatrixRow } from "@shared/ipc-types";

export type TeamSkillsHeatmapProps = {
  rows: SkillMatrixRow[];
  loading?: boolean;
  error?: string | null;
};

type Coverage = "active" | "expired" | "missing";

const CARD_MAX = 377;
const ROW = 32;

type Person = { id: number; name: string; code: string };

/** The drawing at the card's width: names shorten first, then the card scrolls. */
function SkillGrid({
  people,
  cols,
  states,
  unit,
  statusText,
}: {
  people: Person[];
  cols: string[];
  states: Coverage[][];
  unit: string;
  statusText: (s: Coverage) => string;
}) {
  const [ref, width] = useWidth();
  const room = heatmapNameRoom(width, cols.length);
  const rowLabels = people.map((p) => heatmapRowLabel(formatPersonLabel(p.name), p.code, room));
  const { height, minWidth } = heatmapLayout(rowLabels, cols.length, ROW);

  return (
    <div ref={ref} className="h-full overflow-auto">
      <div style={{ minWidth }}>
        <Heatmap
          rows={rowLabels}
          cols={cols}
          values={states.map((line) => line.map((s) => (s === "active" ? 1 : 0)))}
          hot={states.map((line) => line.map((s) => s === "expired"))}
          cellValue={states.map((line) => line.map(statusText))}
          unit={unit}
          max={1}
          height={height}
          angledCols
          legend={false}
        />
      </div>
    </div>
  );
}

export function TeamSkillsHeatmap({ rows, loading, error }: TeamSkillsHeatmapProps) {
  const { t } = useTranslation("personnel");

  const { people, skills, cell } = useMemo(() => {
    const peopleMap = new Map<number, Person>();
    const skillsMap = new Map<string, string>();
    const cells = new Map<string, Coverage>();

    for (const row of rows) {
      peopleMap.set(row.personnel_id, {
        id: row.personnel_id,
        name: row.full_name,
        code: row.employee_code,
      });
      if (row.skill_code) {
        skillsMap.set(row.skill_code, row.skill_label ?? row.skill_code);
        const status = (row.coverage_status || "missing") as Coverage;
        cells.set(`${row.personnel_id}:${row.skill_code}`, status);
      }
    }

    return {
      people: [...peopleMap.values()].sort((a, b) => a.name.localeCompare(b.name)),
      skills: [...skillsMap.entries()]
        .map(([code, label]) => ({ code, label }))
        .sort((a, b) => a.label.localeCompare(b.label)),
      cell: cells,
    };
  }, [rows]);

  if (error) {
    return <div className="text-sm text-destructive">{error}</div>;
  }
  if (loading) {
    return <p className="text-sm text-text-muted">{t("common.loading")}</p>;
  }
  if (people.length === 0 || skills.length === 0) {
    return <EmptyState title={t("crews.detail.emptySkills")} />;
  }

  const states = people.map((p) =>
    skills.map((s): Coverage => cell.get(`${p.id}:${s.code}`) ?? "missing"),
  );
  const statusText = (s: Coverage) => t(`crews.detail.coverageStatus.${s}`);

  return (
    <ChartCard
      testId="team-skills-card"
      title={t("crews.detail.skillMap")}
      exportName="team-skills"
      height={Math.min(CARD_MAX, people.length * ROW + 120)}
      legend={[
        { label: statusText("active"), color: "var(--dv-1)", kind: "bar" },
        { label: statusText("expired"), color: DV.hi, kind: "bar" },
        { label: statusText("missing"), color: "var(--surface-3)", kind: "bar" },
      ]}
      views={[
        {
          id: "heat",
          label: t("crews.detail.skillMapView"),
          icon: Grid3x3,
          render: () => (
            <SkillGrid
              people={people}
              cols={uniqueLabels(skills.map((s) => s.label))}
              states={states}
              unit={t("crews.detail.coverage")}
              statusText={statusText}
            />
          ),
        },
      ]}
      table={{
        columns: [
          { key: "person", label: t("crews.detail.skillMapPerson") },
          { key: "code", label: t("list.columns.code") },
          { key: "skill", label: t("crews.detail.skill") },
          { key: "coverage", label: t("crews.detail.coverage") },
        ],
        rows: people.flatMap((p, i) =>
          skills.map((s, j) => ({
            person: formatPersonLabel(p.name),
            code: p.code,
            skill: s.label,
            coverage: statusText(states[i]?.[j] ?? "missing"),
          })),
        ),
      }}
    />
  );
}
