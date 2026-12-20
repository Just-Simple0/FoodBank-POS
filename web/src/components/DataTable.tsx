import {
  flexRender,
  getCoreRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type RowData,
  type SortingState,
} from "@tanstack/react-table";
import { useEffect, useState, type ReactNode } from "react";
import { cn } from "../lib/cn";
import { formatCount } from "../lib/format";
import { IconButton } from "./Button";
import { EmptyState } from "./EmptyState";

declare module "@tanstack/react-table" {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface ColumnMeta<TData extends RowData, TValue> {
    /** 숫자 열은 오른쪽, 버튼 열은 가운데. */
    align?: "left" | "right" | "center";
    /** 칸 너비 등(th와 td에 함께 붙는다). */
    className?: string;
  }
}

const PAGE_SIZE = 50;

interface DataTableProps<T> {
  /** 화면 읽기 프로그램이 읽을 표 이름. */
  label: string;
  // 열마다 값 타입이 달라 any로 받는다(TanStack Table 권장 방식).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  columns: ColumnDef<T, any>[];
  data: readonly T[] | undefined;
  getRowId?: (row: T) => string;
  initialSorting?: SortingState;
  /** 처음 불러오는 중. 빈 줄 자리를 보여 준다. */
  loading?: boolean;
  /** 이미 보이는 내용을 새로 받는 중. 내용은 그대로 두고 위에 얇은 진행 표시만. */
  refreshing?: boolean;
  /** 비었을 때. 글이면 빈 상태 조각(선물 상자 + 한 줄)으로 보여 준다. */
  empty?: ReactNode;
  pageSize?: number;
  /** 건수 단위(아래 줄 "모두 312개 중 …"). */
  unit?: string;
  /** 고른 줄(옅은 연두 바탕). */
  isSelected?: (row: T) => boolean;
  /** 이 값이 바뀌면 첫 쪽으로(예: 새 검색어). 같은 조건으로 다시 받을 때는 보던 쪽을 지킨다. */
  pageResetKey?: unknown;
  /** 서버가 정렬하고 쪽을 나눌 때. data는 지금 쪽의 줄만, total은 전체 건수. */
  server?: ServerPaging;
}

interface ServerPaging {
  total: number;
  /** 0부터. */
  pageIndex: number;
  onPageChange: (pageIndex: number) => void;
  sorting: SortingState;
  onSortingChange: (sorting: SortingState) => void;
}

const alignClass = { left: "text-left", right: "text-right", center: "text-center" } as const;

export function DataTable<T>({
  label,
  columns,
  data,
  getRowId,
  initialSorting = [],
  loading = false,
  refreshing = false,
  empty = "표시할 내용이 없어요.",
  pageSize = PAGE_SIZE,
  unit = "건",
  isSelected,
  pageResetKey,
  server,
}: DataTableProps<T>) {
  const [localSorting, setSorting] = useState<SortingState>(initialSorting);
  const [localPagination, setPagination] = useState({ pageIndex: 0, pageSize });
  const rows = (data ?? []) as T[];
  const sorting = server ? server.sorting : localSorting;
  const pagination = server ? { pageIndex: server.pageIndex, pageSize } : localPagination;

  const table = useReactTable({
    data: rows,
    columns,
    getRowId,
    state: { sorting, pagination },
    manualSorting: !!server,
    manualPagination: !!server,
    ...(server ? { rowCount: server.total } : {}),
    // 숫자 열도 처음 누르면 오름차순(▲). 세 번째 누르면 정렬 해제.
    sortDescFirst: false,
    // 창으로 돌아올 때 등 같은 목록을 다시 받아도 보던 쪽을 지킨다.
    autoResetPageIndex: false,
    onSortingChange: (u) => {
      if (server) {
        server.onSortingChange(typeof u === "function" ? u(server.sorting) : u);
        return;
      }
      setSorting(u);
      // 정렬을 바꾸면 첫 쪽부터 본다.
      setPagination((p) => ({ ...p, pageIndex: 0 }));
    },
    onPaginationChange: (u) => {
      if (server) {
        const next = typeof u === "function" ? u(pagination) : u;
        server.onPageChange(next.pageIndex);
        return;
      }
      setPagination(u);
    },
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
  });

  const total = server ? server.total : rows.length;
  const pageCount = Math.max(1, server ? Math.ceil(server.total / pageSize) : table.getPageCount());
  const pageIndex = Math.min(pagination.pageIndex, pageCount - 1);

  // 목록이 줄어 보던 쪽이 없어지면 마지막 쪽으로. 서버 쪽 나누기는 부르는 쪽이 맡는다.
  useEffect(() => {
    if (!server && localPagination.pageIndex > pageCount - 1) setPagination((p) => ({ ...p, pageIndex: pageCount - 1 }));
  }, [server, localPagination.pageIndex, pageCount]);

  const [lastResetKey, setLastResetKey] = useState(pageResetKey);
  if (!Object.is(lastResetKey, pageResetKey)) {
    setLastResetKey(pageResetKey);
    setPagination((p) => ({ ...p, pageIndex: 0 }));
  }
  const colCount = table.getVisibleLeafColumns().length;

  return (
    <div className="overflow-hidden rounded-panel bg-surface shadow-card">
      <div className="relative overflow-x-auto">
        {refreshing && !loading && (
          <div role="status" aria-label="새로 불러오는 중" className="absolute inset-x-0 top-0 z-10 h-0.5 overflow-hidden bg-mint">
            <div className="progress-bar h-full w-1/3 animate-[progress_1.1s_linear_infinite] bg-forest" />
          </div>
        )}
        <table className="w-full border-collapse text-[14.5px]" aria-label={label} aria-busy={loading || refreshing || undefined}>
          <thead>
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id} className="bg-surface2">
                {hg.headers.map((h) => {
                  const meta = h.column.columnDef.meta;
                  const align = alignClass[meta?.align ?? "left"];
                  const sorted = h.column.getIsSorted();
                  const canSort = h.column.getCanSort();
                  const content = h.isPlaceholder ? null : flexRender(h.column.columnDef.header, h.getContext());
                  return (
                    <th
                      key={h.id}
                      scope="col"
                      aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : canSort ? "none" : undefined}
                      className={cn("h-[42px] px-4 text-[13px] font-bold whitespace-nowrap", sorted ? "text-forest" : "text-mut", align, meta?.className)}
                    >
                      {canSort ? (
                        <button
                          type="button"
                          onClick={h.column.getToggleSortingHandler()}
                          className={cn(
                            "group -mx-1.5 inline-flex items-center gap-1 rounded-key px-1.5 py-0.5 font-bold hover:bg-fill hover:text-forest",
                            meta?.align === "right" && "flex-row-reverse",
                          )}
                        >
                          <span>{content}</span>
                          {/* 정렬한 열만 ▲·▼. 정렬하지 않은 열은 마우스·초점이 갈 때만 흐리게 보여 누를 수 있다고 알린다. */}
                          <span
                            aria-hidden
                            className={cn(
                              "text-[11px]",
                              sorted ? "text-forest" : "text-mut opacity-0 group-hover:opacity-60 group-focus-visible:opacity-60",
                            )}
                          >
                            {sorted === "asc" ? "▲" : sorted === "desc" ? "▼" : "▲▼"}
                          </span>
                        </button>
                      ) : (
                        content
                      )}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody>
            {loading ? (
              Array.from({ length: 5 }, (_, i) => (
                <tr key={i}>
                  <td colSpan={colCount} className="h-[50px] border-t border-line2 px-4">
                    <span className="block h-3 w-2/3 animate-pulse rounded-key bg-fillh" />
                  </td>
                </tr>
              ))
            ) : table.getRowModel().rows.length === 0 ? (
              <tr>
                <td colSpan={colCount} className="border-t border-line2 px-4 text-center text-mut">
                  {typeof empty === "string" ? <EmptyState title={empty} /> : <div className="py-12">{empty}</div>}
                </td>
              </tr>
            ) : (
              table.getRowModel().rows.map((row) => (
                <tr key={row.id} className={cn(isSelected?.(row.original) ? "bg-sprout" : "hover:bg-off")} aria-selected={isSelected ? isSelected(row.original) : undefined}>
                  {row.getVisibleCells().map((cell) => {
                    const meta = cell.column.columnDef.meta;
                    return (
                      <td key={cell.id} className={cn("h-[50px] border-t border-line2 px-4 py-1.5", alignClass[meta?.align ?? "left"], meta?.className)}>
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </td>
                    );
                  })}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <Pager
        total={total}
        pageIndex={pageIndex}
        pageCount={pageCount}
        pageSize={pageSize}
        unit={unit}
        onPage={(i) => table.setPageIndex(i)}
        hidden={loading}
      />
    </div>
  );
}

/** 보여 줄 쪽 번호: 지금 쪽을 가운데 둔 많아야 size개(처음·끝은 맨 처음·맨 끝 단추로 간다). */
export function pageWindow(pageIndex: number, pageCount: number, size = 5): number[] {
  const n = Math.min(size, pageCount);
  const start = Math.max(0, Math.min(pageIndex - Math.floor(n / 2), pageCount - n));
  return Array.from({ length: n }, (_, i) => start + i);
}

function Pager({
  total,
  pageIndex,
  pageCount,
  pageSize,
  unit,
  onPage,
  hidden,
}: {
  total: number;
  pageIndex: number;
  pageCount: number;
  pageSize: number;
  unit: string;
  onPage: (i: number) => void;
  hidden: boolean;
}) {
  if (hidden) return null;
  const from = total === 0 ? 0 : pageIndex * pageSize + 1;
  const to = Math.min(total, (pageIndex + 1) * pageSize);
  const first = pageIndex === 0;
  const last = pageIndex >= pageCount - 1;
  return (
    <nav aria-label="쪽 이동" className="flex flex-wrap items-center justify-between gap-3 border-t border-line py-2 pr-3 pl-4 text-[13.5px]">
      <p className="num text-mut">
        모두 <strong className="font-semibold text-ink">{formatCount(total)}</strong>
        {unit}
        {total > pageSize && (
          <>
            {" "}
            중 {formatCount(from)}–{formatCount(to)} · 한 쪽에 {formatCount(pageSize)}
            {unit}
          </>
        )}
      </p>
      {pageCount > 1 && (
        <div className="flex flex-wrap items-center gap-0.5">
          <IconButton icon="first" label="맨 처음" disabled={first} onClick={() => onPage(0)} />
          <IconButton icon="left" label="이전 쪽" disabled={first} onClick={() => onPage(pageIndex - 1)} />
          {pageWindow(pageIndex, pageCount).map((p) => (
            <button
              key={p}
              type="button"
              aria-label={`${p + 1}쪽`}
              aria-current={p === pageIndex ? "page" : undefined}
              className={cn(
                "num inline-flex h-[34px] min-w-[34px] items-center justify-center rounded-ctl-sm px-1.5 transition-colors duration-150 ease-out",
                p === pageIndex ? "bg-forest font-extrabold text-on" : "font-semibold text-mut hover:bg-fill hover:text-forest",
              )}
              onClick={() => onPage(p)}
            >
              {p + 1}
            </button>
          ))}
          <IconButton icon="right" label="다음 쪽" disabled={last} onClick={() => onPage(pageIndex + 1)} />
          <IconButton icon="last" label="맨 끝" disabled={last} onClick={() => onPage(pageCount - 1)} />
          <span className="num ml-2.5 text-mut">{formatCount(pageCount)}쪽</span>
        </div>
      )}
    </nav>
  );
}
