import {
  type ColumnDef,
  type ColumnFiltersState,
  type SortingState,
  type Table as TanStackTable,
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  type RowData,
  useReactTable,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import {
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { UNSAFE_RouteContext as RouteContext } from "react-router-dom";

import { mfTable } from "@/design-system/tokens";
import { useViewportBoundedHeight } from "@/hooks/use-viewport-bounded-height";
import { cn } from "@/lib/utils";

import { Input } from "../ui/input";
import { ScrollFrame } from "../ui/scroll-frame";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";

import { ColumnResizeHandle } from "./ColumnResizeHandle";
import { DataTablePagination } from "./DataTablePagination";
import { MIN_COLUMN_WIDTH, useColumnWidths } from "./use-column-widths";

// ─── Types ────────────────────────────────────────────────────────

declare module "@tanstack/react-table" {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface ColumnMeta<TData extends RowData, TValue> {
    /**
     * Compact tables: the column that takes the width left over, its text cut with "…" (give the
     * cell a `title` with the full text). Every other column keeps the width of its content.
     */
    grow?: boolean;
    /** Width the growing column keeps when the table is wider than its frame (default 13rem). */
    growMinClass?: string;
    /**
     * Classes put on the column's header and on every cell together (e.g. `max-[1399px]:hidden` to
     * drop a non-essential column on narrower windows without leaving a stray header or cell).
     */
    className?: string;
    /**
     * Compact tables: the column stays in view on the start edge while the table scrolls sideways
     * (the identifying columns: code and name). Give it to the first columns, in order.
     */
    frozen?: boolean;
    /** Narrowest the user may drag this column (px, default 64). */
    minWidth?: number;
  }
}

/** The id TanStack gives a column definition (explicit `id`, else its `accessorKey`). */
function columnId<TData, TValue>(def: ColumnDef<TData, TValue>): string | undefined {
  if (def.id != null) return def.id;
  return "accessorKey" in def && def.accessorKey != null ? String(def.accessorKey) : undefined;
}

/**
 * Key of the widths of a table that names none: the screen it is on and its first three columns.
 * The screen is the route pattern (`studies/:studyId`), not the concrete path, so the widths are
 * shared by every record of a screen; outside a router (tests) it is the location path.
 */
function defaultWidthsKey<TData, TValue>(
  columns: ColumnDef<TData, TValue>[],
  routePattern: string,
): string {
  const where =
    routePattern !== ""
      ? routePattern
      : typeof window === "undefined"
        ? ""
        : `${window.location.pathname}${window.location.hash.split("?")[0] ?? ""}`;
  return `${where}::${columns
    .slice(0, 3)
    .map((c) => columnId(c) ?? "")
    .join("|")}`;
}

/** A column the user has sized: exactly this wide, whatever the content (cut with "…"). */
function widthStyle(px: number) {
  return { width: px, minWidth: px, maxWidth: px } as const;
}

/** Frozen columns stay frozen while they take at most this share of the frame's width. */
const MAX_FROZEN_SHARE = 0.5;

/**
 * Props of a frozen cell: stuck to the start edge at the offset measured for its position (the
 * `--frozen-N` variables of the table), the last one with a thin rule on its far side.
 */
function frozenProps(index: number, last: boolean) {
  return {
    "data-frozen": index,
    "data-frozen-last": last ? "" : undefined,
    style: { insetInlineStart: `var(--frozen-${index}, 0px)` },
  } as const;
}

export interface DataTableProps<TData, TValue> {
  /** TanStack column definitions */
  columns: ColumnDef<TData, TValue>[];
  /** The data array to render */
  data: TData[];
  /** Enable the global search input above the table */
  searchable?: boolean;
  /** Search input placeholder override (default: i18n table.searchPlaceholder) */
  searchPlaceholder?: string;
  /** Initial page size (default: 10) */
  pageSize?: number;
  /**
   * `false`: every row is shown, with no pager (a short, fixed list, or one the screen loads in
   * batches itself). Default true.
   */
  paginated?: boolean;
  /** Callback when a row is clicked */
  onRowClick?: (row: TData) => void;
  /**
   * The rows may be updated in place while the user reads them: the page stays where it is, and
   * goes back to the first one only for a new sort, search or load (`isLoading`).
   */
  keepPage?: boolean;
  /** With `keepPage`: a filter applied outside the table; another value is another list to read. */
  pageResetKey?: string;
  /** Highlight selected row (e.g. registry two-pane selection) */
  isRowSelected?: (row: TData) => boolean;
  /** Show a loading skeleton instead of data */
  isLoading?: boolean;
  /** Number of skeleton rows to display when loading (default: 5) */
  skeletonRows?: number;
  /** Replaces the default "no results" row text (e.g. a message that says why it is empty) */
  emptyMessage?: string;
  /** Additional className for the outer wrapper */
  className?: string;
  /**
   * `compact`: one line per row (34 px header, 8 px cell padding, nothing wraps). A table wider
   * than its space scrolls sideways, faded at the hidden edge, with a slim track under it.
   */
  density?: "comfortable" | "compact";
  /** Name of the scroll region of a compact table, read by screen readers when it scrolls. */
  scrollLabel?: string;
  /**
   * Compact tables on a list screen: the frame takes the whole height of its pane (the sideways bar
   * sits at the bottom of the visible area, like a data grid) instead of only the height of its rows.
   */
  fillHeight?: boolean;
  /**
   * Comfortable tables: no height limit, so every row shows and the page scrolls (a short, fixed
   * list that must not scroll inside its own frame). Default false.
   */
  unboundedHeight?: boolean;
  /** Sort applied when the table mounts (the user can change it from the headers). */
  initialSorting?: SortingState | undefined;
  /**
   * The order is kept by the screen (a ranking the backend sorts): the rows are shown as given,
   * the headers of the sortable columns report the click here, and the arrow follows `sorting`.
   * Without it the table sorts the rows it holds itself.
   */
  serverSorting?: { sorting: SortingState; onSortingChange: (next: SortingState) => void };
  /**
   * Names the table: the column widths a user drags are kept under this key on this computer.
   * Default: the column ids, so every table keeps its own widths without any extra prop.
   */
  storageKey?: string;
  /** The user can drag the end edge of a column header to resize it (default true). */
  resizableColumns?: boolean;
}

// ─── Sort indicator ───────────────────────────────────────────────

function SortIndicator({ direction }: { direction: false | "asc" | "desc" }) {
  if (direction === "asc") return <ArrowUp className="ml-1 inline h-4 w-4" />;
  if (direction === "desc") return <ArrowDown className="ml-1 inline h-4 w-4" />;
  return <ArrowUpDown className="ml-1 inline h-4 w-4 opacity-40" />;
}

// ─── Skeleton row ─────────────────────────────────────────────────

function SkeletonRow({ colCount }: { colCount: number }) {
  return (
    <TableRow>
      {Array.from({ length: colCount }, (_, i) => (
        <TableCell key={i}>
          <div className="h-4 w-3/4 animate-pulse rounded-full bg-muted" />
        </TableCell>
      ))}
    </TableRow>
  );
}

/** Floor of a comfortable table frame: the header and about six rows. */
const COMFORTABLE_MIN_HEIGHT = 340;

// ─── Frame ────────────────────────────────────────────────────────

/**
 * The table element. Both densities keep their own scroll area inside the visible part of the
 * screen: the rows scroll up and down in it, the header stays put, and the sideways scroll bar
 * under it is always in view (never at the very end of a long list).
 */
function TableFrame({
  compact,
  label,
  fillHeight,
  unboundedHeight,
  fadeStart,
  fixedWidth,
  children,
}: {
  compact: boolean;
  label?: string | undefined;
  fillHeight: boolean;
  unboundedHeight: boolean;
  fadeStart: boolean;
  /** Every column has a width the user set: the table is exactly as wide as their sum. */
  fixedWidth: number | null;
  children: ReactNode;
}) {
  const tableStyle = fixedWidth != null ? { width: fixedWidth } : undefined;
  const frame = useRef<HTMLDivElement>(null);
  useViewportBoundedHeight(frame, !compact && !unboundedHeight, COMFORTABLE_MIN_HEIGHT);
  if (!compact) {
    return (
      <div ref={frame} className="relative w-full overflow-auto">
        <table className="w-full caption-bottom text-sm" style={tableStyle}>
          {children}
        </table>
      </div>
    );
  }
  return (
    <ScrollFrame label={label} boundHeight fillHeight={fillHeight} fadeStart={fadeStart}>
      <table className="w-full caption-bottom text-sm" style={tableStyle}>
        {children}
      </table>
    </ScrollFrame>
  );
}

// ─── DataTable ────────────────────────────────────────────────────

/**
 * Renders a header or cell definition. A render function is called, not mounted as a component:
 * screens rebuild their column definitions when labels, catalogues, permissions or formatters
 * arrive, and `flexRender` would treat each new function as a new component type and re-mount
 * every row — a click landing during that swap was lost and focus jumped. Strings and real
 * components (memo / forwardRef objects) still go through `flexRender`.
 *
 * Rule for column authors: a cell or header that needs hooks returns a component element
 * (`cell: (ctx) => <StatusCell row={ctx.row.original} />`), never calls hooks itself — the
 * element keeps its own hook state when rows come and go. (Hooks in a plain `cell` function are
 * also refused by the rules-of-hooks lint.)
 */
function renderPart<TProps extends object>(
  part: string | ((props: TProps) => ReactNode) | ReactNode | undefined,
  props: TProps,
): ReactNode {
  if (typeof part === "function" && !(part.prototype && part.prototype.isReactComponent)) {
    return (part as (p: TProps) => ReactNode)(props);
  }
  return flexRender(part as Parameters<typeof flexRender>[0], props);
}

export function DataTable<TData, TValue>({
  columns,
  data,
  searchable = false,
  searchPlaceholder,
  pageSize = 10,
  paginated = true,
  keepPage = false,
  pageResetKey,
  onRowClick,
  isRowSelected,
  isLoading = false,
  skeletonRows = 5,
  emptyMessage,
  className,
  density = "comfortable",
  scrollLabel,
  fillHeight = false,
  unboundedHeight = false,
  initialSorting,
  serverSorting,
  storageKey,
  resizableColumns = true,
}: DataTableProps<TData, TValue>) {
  const compact = density === "compact";
  const { t } = useTranslation("common");
  // The widths belong to a table: its screen (the route) and its first columns, so two screens with
  // a "code | name" table keep their own widths, and a trailing column that comes and goes with a
  // permission does not lose them.
  const routePattern = useContext(RouteContext)
    .matches.map((m) => m.route.path ?? "")
    .filter((path) => path !== "")
    .join("/");
  const widthsKey = useMemo(
    () => storageKey ?? defaultWidthsKey(columns, routePattern),
    [storageKey, columns, routePattern],
  );
  const { widths, setWidth, commit, reset } = useColumnWidths(widthsKey, resizableColumns);
  // With a width on every column the sizes are exact: the table is their sum (blank room after the
  // last column when that is narrower than the frame), instead of being stretched over the frame.
  const fixedWidth = useMemo(() => {
    if (!resizableColumns || columns.length === 0) return null;
    let sum = 0;
    for (const c of columns) {
      const id = columnId(c);
      const w = id == null || c.enableResizing === false ? undefined : widths[id];
      if (w == null) return null;
      sum += w;
    }
    return sum;
  }, [resizableColumns, columns, widths]);

  const [ownSorting, setOwnSorting] = useState<SortingState>(initialSorting ?? []);
  const sorting = serverSorting?.sorting ?? ownSorting;
  const setSorting = (updater: SortingState | ((old: SortingState) => SortingState)) => {
    const next = typeof updater === "function" ? updater(sorting) : updater;
    if (serverSorting) serverSorting.onSortingChange(next);
    else setOwnSorting(next);
  };
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
  const [globalFilter, setGlobalFilter] = useState("");

  // Frozen (identifying) columns, in order: they stay on the start edge while the table scrolls.
  const frozenIds = useMemo(
    () =>
      columns
        .filter((c) => c.meta?.frozen)
        .map(columnId)
        .filter((id): id is string => id != null),
    [columns],
  );
  const frozenIndex = (id: string) => frozenIds.indexOf(id);
  const gridRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = gridRef.current;
    if (!compact || frozenIds.length === 0 || !root) return;
    const table = root.querySelector("table");
    if (!table) return;
    // Each frozen column sits right after the widths of the frozen columns before it.
    const heads = Array.from(table.querySelectorAll<HTMLElement>("thead th[data-frozen]"));
    const place = () => {
      const widths = heads.map((th) => th.getBoundingClientRect().width);
      const frame = root.querySelector<HTMLElement>("[data-scroll-frame]");
      // Frozen columns that fill most of a narrow pane would leave no room to scroll: let go.
      const tooWide =
        frame != null &&
        widths.reduce((sum, w) => sum + w, 0) > frame.clientWidth * MAX_FROZEN_SHARE;
      let offset = 0;
      for (let i = 0; i < frozenIds.length; i++) {
        table.style.setProperty(`--frozen-${i}`, tooWide ? "auto" : `${offset}px`);
        offset += widths[i] ?? 0;
      }
    };
    place();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(place);
    ro.observe(table);
    for (const th of heads) ro.observe(th);
    // A narrower pane does not change the table's own size once it overflows: watch the frame.
    const frame = root.querySelector<HTMLElement>("[data-scroll-frame]");
    if (frame) ro.observe(frame);
    return () => ro.disconnect();
  }, [compact, frozenIds, data, isLoading]);

  const table: TanStackTable<TData> = useReactTable({
    data,
    columns,
    state: { sorting, columnFilters, globalFilter },
    onSortingChange: setSorting,
    // A server-sorted ranking flips between the two directions and sorts one column at a time.
    manualSorting: serverSorting != null,
    enableSortingRemoval: serverSorting == null,
    enableMultiSort: serverSorting == null,
    onColumnFiltersChange: setColumnFilters,
    onGlobalFilterChange: setGlobalFilter,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    ...(paginated ? { getPaginationRowModel: getPaginationRowModel() } : {}),
    autoResetPageIndex: !keepPage,
    initialState: {
      pagination: { pageSize },
    },
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: what makes it another list to read
  useEffect(() => {
    if (keepPage) table.setPageIndex(0);
  }, [keepPage, pageResetKey, table, sorting, columnFilters, globalFilter, isLoading]);
  const lastPage = Math.max(0, table.getPageCount() - 1);
  const pastTheEnd = keepPage && table.getState().pagination.pageIndex > lastPage;
  useEffect(() => {
    // Fewer rows than before: the page read no longer exists.
    if (pastTheEnd) table.setPageIndex(lastPage);
  }, [pastTheEnd, lastPage, table]);

  return (
    <div className={cn("space-y-3", className)}>
      {/* Global search */}
      {searchable && (
        <div className="flex items-center">
          <Input
            placeholder={searchPlaceholder ?? t("table.searchPlaceholder")}
            value={globalFilter}
            onChange={(e) => setGlobalFilter(e.target.value)}
            className="max-w-sm"
          />
        </div>
      )}

      {/* Table */}
      <div ref={gridRef} className={cn("rounded-tile border", compact && "overflow-clip")}>
        <TableFrame
          compact={compact}
          label={scrollLabel}
          fillHeight={fillHeight}
          unboundedHeight={unboundedHeight}
          fadeStart={frozenIds.length === 0}
          fixedWidth={fixedWidth}
        >
          <TableHeader>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id}>
                {headerGroup.headers.map((header) => {
                  const canSort = header.column.getCanSort();
                  const sized = widths[header.column.id];
                  const canResize =
                    resizableColumns &&
                    !header.isPlaceholder &&
                    header.subHeaders.length === 0 &&
                    header.column.columnDef.enableResizing !== false;
                  const frozenAt = compact ? frozenIndex(header.column.id) : -1;
                  return (
                    <TableHead
                      key={header.id}
                      className={cn(
                        // The header stays in view while the rows scroll under it.
                        "sticky top-0 z-[2] bg-surface-1",
                        canSort &&
                          "cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        compact && cn(mfTable.header, "h-f34 whitespace-nowrap px-f8"),
                        compact && header.column.columnDef.meta?.grow && "w-full",
                        header.column.columnDef.meta?.className,
                        // A narrowed header is cut at its width, not drawn under its neighbour.
                        sized != null && "overflow-hidden",
                        // A frozen header stays on the start edge, above the other headers.
                        compact &&
                          frozenIndex(header.column.id) >= 0 &&
                          "z-[4] data-[frozen-last]:shadow-[inset_-1px_0_0_var(--surface-border)] rtl:data-[frozen-last]:shadow-[inset_1px_0_0_var(--surface-border)]",
                      )}
                      {...(frozenAt >= 0
                        ? frozenProps(frozenAt, frozenAt === frozenIds.length - 1)
                        : {})}
                      {...(sized != null
                        ? {
                            style: {
                              ...(frozenAt >= 0 ? frozenProps(frozenAt, false).style : undefined),
                              ...widthStyle(sized),
                            },
                          }
                        : {})}
                      onClick={canSort ? header.column.getToggleSortingHandler() : undefined}
                      tabIndex={canSort ? 0 : undefined}
                      onKeyDown={
                        canSort
                          ? (event) => {
                              // Only the header itself: keys from inside it (the resize handle)
                              // keep their own meaning.
                              if (event.target !== event.currentTarget) return;
                              if (event.key === "Enter" || event.key === " ") {
                                event.preventDefault();
                                header.column.getToggleSortingHandler()?.(event);
                              }
                            }
                          : undefined
                      }
                      aria-sort={
                        header.column.getIsSorted() === "asc"
                          ? "ascending"
                          : header.column.getIsSorted() === "desc"
                            ? "descending"
                            : "none"
                      }
                    >
                      {header.isPlaceholder ? null : (
                        <span
                          className={cn(
                            "inline-flex items-center",
                            sized != null && "max-w-full [&>svg]:shrink-0",
                          )}
                        >
                          {sized != null ? (
                            <span className="min-w-0 truncate">
                              {renderPart(header.column.columnDef.header, header.getContext())}
                            </span>
                          ) : (
                            renderPart(header.column.columnDef.header, header.getContext())
                          )}
                          {canSort && <SortIndicator direction={header.column.getIsSorted()} />}
                        </span>
                      )}
                      {canResize ? (
                        <ColumnResizeHandle
                          minWidth={header.column.columnDef.meta?.minWidth ?? MIN_COLUMN_WIDTH}
                          width={sized ?? null}
                          onResize={(px, persist) => setWidth(header.column.id, px, persist)}
                          onCommit={commit}
                          onReset={() => reset(header.column.id)}
                        />
                      ) : null}
                    </TableHead>
                  );
                })}
              </TableRow>
            ))}
          </TableHeader>

          <TableBody>
            {isLoading ? (
              Array.from({ length: skeletonRows }, (_, i) => (
                <SkeletonRow key={i} colCount={columns.length} />
              ))
            ) : table.getRowModel().rows.length > 0 ? (
              table.getRowModel().rows.map((row) => {
                const selected = isRowSelected?.(row.original) ?? row.getIsSelected();
                return (
                  <TableRow
                    key={row.id}
                    data-state={selected ? "selected" : undefined}
                    className={cn(
                      "group/row",
                      onRowClick && "cursor-pointer",
                      selected && "bg-muted",
                    )}
                    onClick={onRowClick ? () => onRowClick(row.original) : undefined}
                  >
                    {row.getVisibleCells().map((cell) => {
                      const grow = compact && cell.column.columnDef.meta?.grow;
                      const frozen = compact ? frozenIndex(cell.column.id) : -1;
                      const sized = widths[cell.column.id];
                      return (
                        <TableCell
                          key={cell.id}
                          {...(frozen >= 0
                            ? frozenProps(frozen, frozen === frozenIds.length - 1)
                            : {})}
                          {...(sized != null
                            ? {
                                style: {
                                  ...(frozen >= 0 ? frozenProps(frozen, false).style : undefined),
                                  ...widthStyle(sized),
                                },
                              }
                            : {})}
                          className={cn(
                            compact && "whitespace-nowrap px-f8 py-f5",
                            cell.column.columnDef.meta?.className,
                            // Frozen: opaque, so scrolled cells pass under it; follows the row state.
                            frozen >= 0 &&
                              "sticky z-[3] bg-background group-hover/row:bg-[color-mix(in_srgb,var(--muted)_50%,var(--background))] group-data-[state=selected]/row:bg-muted data-[frozen-last]:shadow-[inset_-1px_0_0_var(--surface-border)] rtl:data-[frozen-last]:shadow-[inset_1px_0_0_var(--surface-border)]",
                            grow &&
                              cn(
                                cell.column.columnDef.meta?.growMinClass ?? "min-w-[13rem]",
                                "max-w-0",
                              ),
                            // A column the user sized: the text is cut at that width with "…", and
                            // the caps a screen put on its cell content no longer apply.
                            sized != null &&
                              "overflow-hidden whitespace-nowrap break-words text-ellipsis [&>*]:!max-w-none [&_[class*=min-w-]]:!min-w-0",
                          )}
                        >
                          {grow ? (
                            <div className="truncate">
                              {renderPart(cell.column.columnDef.cell, cell.getContext())}
                            </div>
                          ) : (
                            renderPart(cell.column.columnDef.cell, cell.getContext())
                          )}
                        </TableCell>
                      );
                    })}
                  </TableRow>
                );
              })
            ) : (
              <TableRow>
                <TableCell colSpan={columns.length} className="h-24 text-center text-text-muted">
                  {emptyMessage ?? t("label.noResults")}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </TableFrame>
      </div>

      {/* Pagination */}
      {!isLoading && paginated && <DataTablePagination table={table} />}
    </div>
  );
}
