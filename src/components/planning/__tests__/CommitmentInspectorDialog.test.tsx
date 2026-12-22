/**
 * The inspector reads a commitment's change log once when it opens. The page hands it a new
 * function on every render, and reading the log re-renders the page: the function must not start
 * another read, or the two feed each other without end.
 */
import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import type { ScheduleCommitment } from "@shared/ipc-types";

import { CommitmentInspectorDialog } from "../CommitmentInspectorDialog";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));
vi.mock("@/components/common/LinkedEntityBadge", () => ({ LinkedEntityBadge: () => null }));

const commitment = {
  id: 4,
  source_type: "work_order",
  source_id: 104,
  schedule_period_start: "2026-03-02",
  schedule_period_end: "2026-03-15",
  committed_start: "2026-03-04T08:00:00Z",
  committed_end: "2026-03-04T16:00:00Z",
  assigned_team_id: 2,
  status: "committed",
  frozen_at: null,
  row_version: 1,
} as unknown as ScheduleCommitment;

describe("CommitmentInspectorDialog change log", () => {
  it("is read once per opened commitment, however often the page re-renders", () => {
    const load = vi.fn();
    const page = (shown: ScheduleCommitment, open = true) => (
      <CommitmentInspectorDialog
        open={open}
        onOpenChange={() => {}}
        commitment={shown}
        changeLog={[]}
        loadingChangeLog={false}
        // A new function on every render, as the page passes it.
        onLoadChangeLog={(id) => load(id)}
      />
    );
    const { rerender } = render(page(commitment), { wrapper: MemoryRouter });
    rerender(page(commitment));
    // A board reload hands over a new object for the same unchanged commitment.
    rerender(page({ ...commitment }));
    expect(load.mock.calls).toEqual([[4]]);

    // Another commitment, or the same one opened again, is read again.
    const other = { ...commitment, id: 5 };
    rerender(page(other));
    rerender(page(other, false));
    rerender(page(other));
    expect(load.mock.calls).toEqual([[4], [5], [5]]);

    // A change made to it meanwhile adds history, so it is read again.
    rerender(page({ ...other, row_version: 2 }));
    expect(load.mock.calls).toEqual([[4], [5], [5], [5]]);
  });
});
