/**
 * Rest days on the planning board: the shaded columns are the days the site calendar gives
 * (weekly rest days of the site week in force, holidays), never Saturday and Sunday by themselves.
 */
import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PlanningGanttSnapshot } from "@shared/ipc-types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));
vi.mock("@/components/personnel/use-personnel-lists", () => ({
  useAbsenceTypeLookup: () => () => null,
}));

type ColumnClasses = (start: number, end: number) => string[];
const library = vi.hoisted(() => ({ columns: undefined as unknown }));
// Stands in for the library (jsdom has no layout): it only keeps the column classes it was given.
vi.mock("react-calendar-timeline", () => {
  const Nothing = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    default: (props: { verticalLineClassNamesForTime?: unknown }) => {
      library.columns = props.verticalLineClassNamesForTime;
      return null;
    },
    DateHeader: () => null,
    SidebarHeader: () => null,
    TimelineHeaders: Nothing,
    TimelineMarkers: Nothing,
    TodayMarker: () => null,
  };
});

import { PlanningBoard } from "../PlanningBoard";

const DAY = 86_400_000;
// Sunday 2026-10-11 to Saturday 2026-10-17, local days.
const start = new Date(2026, 9, 11).getTime();
const dayStart = (offset: number) => new Date(2026, 9, 11 + offset).getTime();

function renderBoard(rest_days: string[]) {
  const gantt = {
    period_start: "2026-10-11T00:00:00Z",
    period_end: "2026-10-18T00:00:00Z",
    commitments: [],
    locked_windows: [],
    capacity: [],
    assignee_lanes: [],
    crew_lanes: [],
    proposed_work_orders: [],
    rest_days,
  } satisfies PlanningGanttSnapshot;
  render(
    <PlanningBoard
      gantt={gantt}
      commitments={[]}
      capacityLoad={[]}
      lockedWindows={[]}
      visibleStart={start}
      visibleEnd={dayStart(7)}
      horizonStart={start}
      horizonEnd={dayStart(7)}
      onVisibleTimeChange={vi.fn()}
      selectedCommitmentId={null}
      onSelectCommitment={vi.fn()}
      onReschedule={vi.fn()}
    />,
  );
}

/** Days of October 2026 the board shades. */
function shadedDays(): number[] {
  const columns = library.columns as ColumnClasses | undefined;
  if (!columns) return [];
  return [0, 1, 2, 3, 4, 5, 6]
    .filter((offset) =>
      columns(dayStart(offset), dayStart(offset + 1) - 1).includes("mf-rt-col--rest-day"),
    )
    .map((offset) => 11 + offset);
}

beforeEach(() => {
  library.columns = undefined;
});

describe("Rest days on the planning board", () => {
  it("shades the site's rest days and holidays, and leaves Sunday a working day", () => {
    // Friday 16 and Saturday 17 rest, Wednesday 14 holiday.
    renderBoard(["2026-10-14", "2026-10-16", "2026-10-17"]);
    expect(shadedDays()).toEqual([14, 16, 17]);
  });

  it("shades nothing when the calendar gives no rest day", () => {
    renderBoard([]);
    expect(shadedDays()).toEqual([]);
  });

  it("shades the hours of a rest day, but not a column wider than a day", () => {
    renderBoard(["2026-10-16"]);
    const columns = library.columns as ColumnClasses;
    const friday = dayStart(5);
    expect(columns(friday + 3_600_000, friday + 7_200_000 - 1)).toContain("mf-rt-col--rest-day");
    expect(columns(friday, friday + 7 * DAY - 1)).toEqual([]);
  });
});
