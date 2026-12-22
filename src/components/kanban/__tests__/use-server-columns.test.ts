import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useServerColumns } from "../use-server-columns";

const LANES = [{ id: "ready", statuses: ["ready_to_schedule"] }];

describe("useServerColumns", () => {
  it("reads a lane again with all the cards already loaded, and another query from the start", async () => {
    const cards = Array.from({ length: 50 }, (_, i) => ({ id: i + 1 }));
    const fetchPage = vi.fn(
      async (_statuses: readonly string[], offset: number, limit: number) => ({
        items: cards.slice(offset, offset + limit),
        total: cards.length,
      }),
    );
    const { result, rerender } = renderHook(
      ({ queryKey }) => useServerColumns({ lanes: LANES, fetchPage, pageSize: 20, queryKey }),
      { initialProps: { queryKey: "a" } },
    );
    await waitFor(() => expect(result.current.items).toHaveLength(20));
    act(() => result.current.loadMore("ready"));
    await waitFor(() => expect(result.current.items).toHaveLength(40));

    act(() => result.current.reload());
    await waitFor(() => expect(fetchPage).toHaveBeenLastCalledWith(["ready_to_schedule"], 0, 40));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.items).toHaveLength(40);

    rerender({ queryKey: "b" });
    await waitFor(() => expect(fetchPage).toHaveBeenLastCalledWith(["ready_to_schedule"], 0, 20));
    await waitFor(() => expect(result.current.items).toHaveLength(20));
  });
});
