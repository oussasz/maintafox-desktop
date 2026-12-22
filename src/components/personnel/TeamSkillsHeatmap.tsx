/**
 * People × skills coverage heatmap for a crew (read-only), on the shared chart system: covered in
 * the series colour, expired in the critical colour, missing left blank; the same cells as a table.
 */

import { Grid3x3 } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { ChartCard, DV } from "@/components/dataviz";
import { HEATMAP_CHROME, PinnedHeatmap } from "@/components/personnel/PinnedHeatmap";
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
      height={Math.min(CARD_MAX, HEATMAP_CHROME + people.length * ROW)}
      legend={[
        { label: statusText("active"), color: "var(--dv-1)", kind: "bar" },
        { label: statusText("expired"), color: DV.bad, kind: "bar" },
        { label: statusText("missing"), color: "var(--surface-2)", kind: "bar" },
      ]}
      views={[
        {
          id: "heat",
          label: t("crews.detail.skillMapView"),
          icon: Grid3x3,
          render: () => (
            <PinnedHeatmap
              people={people.map((p) => ({ name: formatPersonLabel(p.name), code: p.code }))}
              columns={skills.map((s) => s.label)}
              values={states.map((line) => line.map((s) => (s === "active" ? 1 : 0)))}
              bad={states.map((line) => line.map((s) => s === "expired"))}
              cellValue={states.map((line) => line.map(statusText))}
              unit={t("crews.detail.coverage")}
              rowHeight={ROW}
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
