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

declare module "@tanstack/react-table" {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface ColumnMeta<TData extends RowData, TValue> {
    /** 숫자 열은 오른쪽, 버튼 열은 가운데. */
    align?: "left" | "right" | "center";
    /** 칸 너비 등(th와 td에 함께 붙는다). */
    className?: string;
  }
}

export const PAGE_SIZE = 50;

export interface DataTableProps<T> {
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
  empty?: ReactNode;
  pageSize?: number;
  /** 이 값이 바뀌면 첫 쪽으로(예: 새 검색어). 같은 조건으로 다시 받을 때는 보던 쪽을 지킨다. */
  pageResetKey?: unknown;
  /** 서버가 정렬하고 쪽을 나눌 때. data는 지금 쪽의 줄만, total은 전체 건수. */
  server?: ServerPaging;
}

export interface ServerPaging {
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
    <div className="overflow-hidden rounded-panel border border-line bg-paper">
      <div className="relative overflow-x-auto">
        {refreshing && !loading && (
          <div role="status" aria-label="새로 불러오는 중" className="absolute inset-x-0 top-0 z-10 h-0.5 overflow-hidden bg-leaf-soft">
            <div className="progress-bar h-full w-1/3 animate-[progress_1.1s_linear_infinite] bg-leaf" />
          </div>
        )}
        <table className="w-full border-collapse text-[15px]" aria-label={label} aria-busy={loading || refreshing || undefined}>
          <thead>
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id} className="border-b border-line bg-husk/60">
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
                      className={cn("h-11 px-4 font-semibold whitespace-nowrap text-ink-soft", align, meta?.className)}
                    >
                      {canSort ? (
                        <button
                          type="button"
                          onClick={h.column.getToggleSortingHandler()}
                          className={cn(
                            "-mx-1.5 inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-husk hover:text-ink",
                            meta?.align === "right" && "flex-row-reverse",
                          )}
                        >
                          <span>{content}</span>
                          <span aria-hidden className={cn("text-[11px]", sorted ? "text-leaf" : "text-ink-faint/50")}>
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
                <tr key={i} className="border-b border-line last:border-0">
                  <td colSpan={colCount} className="h-11 px-4">
                    <span className="block h-3 w-2/3 animate-pulse rounded bg-husk" />
                  </td>
                </tr>
              ))
            ) : table.getRowModel().rows.length === 0 ? (
              <tr>
                <td colSpan={colCount} className="px-4 py-12 text-center text-ink-soft">
                  {empty}
                </td>
              </tr>
            ) : (
              table.getRowModel().rows.map((row) => (
                <tr key={row.id} className="border-b border-line last:border-0 hover:bg-rice">
                  {row.getVisibleCells().map((cell) => {
                    const meta = cell.column.columnDef.meta;
                    return (
                      <td key={cell.id} className={cn("h-11 px-4 py-1.5", alignClass[meta?.align ?? "left"], meta?.className)}>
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
        onPage={(i) => table.setPageIndex(i)}
        hidden={loading}
      />
    </div>
  );
}

/** 보여 줄 쪽 번호. 처음·끝은 늘 보이고, 지금 쪽 앞뒤 2쪽씩. 사이가 비면 null(…). */
export function pageWindow(pageIndex: number, pageCount: number): (number | null)[] {
  if (pageCount <= 7) return Array.from({ length: pageCount }, (_, i) => i);
  const set = new Set<number>([0, pageCount - 1]);
  for (let i = pageIndex - 2; i <= pageIndex + 2; i++) if (i >= 0 && i < pageCount) set.add(i);
  const sorted = [...set].sort((a, b) => a - b);
  const out: (number | null)[] = [];
  sorted.forEach((n, i) => {
    const prev = sorted[i - 1];
    if (prev !== undefined && n - prev > 1) out.push(prev + 2 === n ? prev + 1 : null);
    out.push(n);
  });
  return out;
}

function Pager({
  total,
  pageIndex,
  pageCount,
  onPage,
  hidden,
}: {
  total: number;
  pageIndex: number;
  pageCount: number;
  onPage: (i: number) => void;
  hidden: boolean;
}) {
  if (hidden) return null;
  const pages = pageWindow(pageIndex, pageCount);
  const btn = "num h-8 min-w-8 rounded-ctl px-2 text-sm font-semibold disabled:text-ink-faint/60";
  return (
    <nav aria-label="쪽 이동" className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-2.5">
      <p className="num text-sm text-ink-soft">
        총 <strong className="font-semibold text-ink">{formatCount(total)}</strong>건 · {pageIndex + 1} / {pageCount}쪽
      </p>
      {pageCount > 1 && (
        <div className="flex items-center gap-1">
          <button type="button" className={cn(btn, "hover:bg-husk")} disabled={pageIndex === 0} onClick={() => onPage(pageIndex - 1)}>
            이전
          </button>
          {pages.map((p, i) =>
            p === null ? (
              <span key={`gap-${i}`} aria-hidden className="px-1 text-ink-faint">
                …
              </span>
            ) : (
              <button
                key={p}
                type="button"
                aria-label={`${p + 1}쪽`}
                aria-current={p === pageIndex ? "page" : undefined}
                className={cn(btn, p === pageIndex ? "bg-leaf text-white" : "hover:bg-husk")}
                onClick={() => onPage(p)}
              >
                {p + 1}
              </button>
            ),
          )}
          <button
            type="button"
            className={cn(btn, "hover:bg-husk")}
            disabled={pageIndex >= pageCount - 1}
            onClick={() => onPage(pageIndex + 1)}
          >
            다음
          </button>
        </div>
      )}
    </nav>
  );
}
