import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ResourceTimeline } from "@/components/timeline/ResourceTimeline";

const resize = vi.fn();

// Stands in for the library (jsdom has no layout): it mounts its resize detector as the real one
// does, from componentDidMount, and draws one element per bar.
vi.mock("react-calendar-timeline", async () => {
  // The mock is hoisted above the imports, so React comes from here.
  const { Component } = await import("react");
  interface Props {
    items: { id: number; className: string; title: ReactNode }[];
    resizeDetector: {
      addListener: (timeline: { resize: () => void }) => void;
      removeListener: () => void;
    };
  }
  class FakeTimeline extends Component<Props> {
    override componentDidMount() {
      this.props.resizeDetector.addListener({ resize });
    }
    override componentWillUnmount() {
      this.props.resizeDetector.removeListener();
    }
    override render() {
      return this.props.items.map((item) => (
        <div key={item.id} data-testid="bar" className={`rct-item ${item.className}`}>
          {item.title}
        </div>
      ));
    }
  }
  const Nothing = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    default: FakeTimeline,
    DateHeader: () => null,
    SidebarHeader: () => null,
    TimelineHeaders: Nothing,
    TimelineMarkers: Nothing,
    TodayMarker: () => null,
  };
});

const start = Date.parse("2026-03-02T00:00:00");
const end = Date.parse("2026-03-16T00:00:00");
const props = {
  groups: [{ id: 1, title: "Crew A" }],
  items: [
    {
      id: 7,
      group: 1,
      title: "WO-7",
      start_time: start,
      end_time: start + 3_600_000,
      tooltip: "WO-7\nSpare part missing",
    },
  ],
  visibleTimeStart: start,
  visibleTimeEnd: end,
};

describe("ResourceTimeline", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resize.mockClear();
  });

  it("has the library measure again when its own box changes width", () => {
    const observed: { target: Element; notify: () => void }[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private callback: ResizeObserverCallback) {}
        observe(target: Element) {
          observed.push({
            target,
            notify: () => this.callback([], this as unknown as ResizeObserver),
          });
        }
        unobserve() {}
        disconnect() {}
      },
    );
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
    render(<ResourceTimeline {...props} />);
    resize.mockClear();

    act(() => {
      for (const entry of observed) {
        if (entry.target.classList.contains("mf-rt-canvas")) entry.notify();
      }
    });

    expect(resize).toHaveBeenCalled();
  });

  it("describes a bar to screen readers and in the hover card", () => {
    render(<ResourceTimeline {...props} />);
    const bar = screen.getByTestId("bar");
    expect(bar).toHaveTextContent(/^WO-7.*Spare part missing$/);

    fireEvent.mouseMove(bar, { buttons: 0 });
    expect(screen.getByText("Spare part missing")).toBeInTheDocument();

    fireEvent.mouseDown(bar);
    expect(screen.queryByText("Spare part missing")).not.toBeInTheDocument();
  });

  it("draws a bar whose times are unknown", () => {
    const unknown = props.items.map((item) => ({ ...item, start_time: Number.NaN, end_time: 0 }));
    render(<ResourceTimeline {...props} items={unknown} />);
    expect(screen.getByTestId("bar")).toHaveTextContent("Spare part missing");
  });
});
