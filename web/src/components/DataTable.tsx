import {
  getCoreRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type RowData,
  type SortingState,
} from "@tanstack/react-table";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { cn } from "../lib/cn";
import { formatCount } from "../lib/format";
import { openedByKey } from "../lib/pressGuard";
import { clearLeaving, DUR, EASE_MOVE, holdSide, leaveRow, play } from "../lib/motion";
import { useSavedRows, type SavedList } from "../lib/savedRows";
import { BeforeChange } from "./BeforeChange";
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

type CountText = ReactNode | ((r: { from: number; to: number; total: number }) => ReactNode);

interface DataTableProps<T> {
  /** 화면 읽기 프로그램이 읽을 표 이름. */
  label: string;
  // 열마다 값 타입이 달라 any로 받는다(TanStack Table 권장 방식).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  columns: ColumnDef<T, any>[];
  data: readonly T[] | undefined;
  getRowId?: (row: T) => string;
  initialSorting?: SortingState;
  /** 지금 정렬한 열을 알린다(표 위의 안내가 순서를 말할 때). 서버가 정렬하는 표에는 쓰지 않는다. */
  onSorted?: (sorting: SortingState) => void;
  /** 처음 불러오는 중. 빈 줄 자리를 보여 준다. */
  loading?: boolean;
  /** 이미 보이는 내용을 새로 받는 중. 내용은 그대로 두고 위에 얇은 진행 표시만. */
  refreshing?: boolean;
  /** 새로 받지 못해 앞서 받은 내용이 남아 있는지. 이동안은 저장한 줄을 초록으로 알리지 않는다. */
  stale?: boolean;
  /** 비었을 때. 글이면 빈 상태 조각(선물 상자 + 한 줄)으로 보여 준다. */
  empty?: ReactNode;
  pageSize?: number;
  /** 건수 단위(아래 줄 "모두 312개 중 …"). */
  unit?: string;
  /** 고른 줄(옅은 연두 바탕). */
  isSelected?: (row: T) => boolean;
  /** 이 값이 바뀌면 첫 쪽으로(예: 새 검색어). 같은 조건으로 다시 받을 때는 보던 쪽을 지킨다. */
  pageResetKey?: unknown;
  /** 화면 아래까지 채우고 표 안에서만 넘긴다(FillPage 안에서). 머리줄은 붙어 있다. */
  fill?: boolean;
  /** 줄을 열 수 있을 때(4판). ↑↓·Home·End로 줄을 옮기고 Enter로 연다. 줄을 눌러도 열린다(안의 단추·링크·칸을 누른 것은 빼고). */
  onOpenRow?: (row: T) => void;
  /** ↑↓·Home·End로 다른 줄에 갔을 때(판이 옆에 열려 있으면 그 줄을 이어서 보여 주는 화면에서). 초점은 표에 그대로 있다. */
  onMoveRow?: (row: T) => void;
  /** 열 것은 없어도 ↑↓로 줄을 고르는 표(고른 줄에만 단추가 보이는 생명사랑 등). */
  rowNav?: boolean;
  /** 줄에서 누른 키를 표보다 먼저 받는다(←→, Delete 등). preventDefault하면 표의 ↑↓·Enter는 하지 않는다. */
  onRowKey?: (e: KeyboardEvent<HTMLTableRowElement>, row: T) => void;
  /** 저장한 줄을 초록으로 한 번 물들일 때(고객·상품·제공 내역). */
  savedList?: SavedList;
  /** 처리하거나 지워서 빠지는 줄이 옅어지고 아래 줄이 올라와 채울 때(승인 요청, 고객·상품·기록). 거르기·정렬·쪽을 바꿔 달라진 것에는 쓰지 않는다. */
  closeGaps?: boolean;
  /** 조건을 바꾸고 새 목록을 기다리는 동안 앞 조건의 것을 보이는 중. 그 뒤에 달라지는 줄은 빠진 것이 아니라 closeGaps로 움직이지 않는다. */
  outdated?: boolean;
  /**
   * 표에 더할 클래스. table-fixed를 주면 열 폭이 글 길이가 아니라 열마다의 className(w-…)으로 정해져, 찾을 때마다 열이 옆으로 움직이지 않는다.
   * 폭을 적지 않은 열 하나가 남는 자리를 갖고, 판이 열릴 때와 폭이 같은 열은 그 자리에 가만히 있는다.
   */
  tableClass?: string;
  /** 표에 최소 폭(min-w-…)을 두었으면, 상자가 그보다 좁을 때만 옆으로 넘기는 클래스(@max-[…]:overflow-x-auto). table-fixed인 표만 쓴다. */
  sideScroll?: string;
  /** 줄에 더할 클래스. */
  rowClass?: (row: T) => string | undefined;
  /**
   * 찾기 칸에서 ↓로 첫 줄에 들어오게 할 때 쓴다: 표가 여기에 줄로 초점을 옮기는 함수를 넣는다.
   * 줄 id를 주면 그 줄로(판을 닫은 뒤 등). 그런 줄이 없으면 false.
   */
  focusRowsRef?: RefObject<((id?: string) => boolean | void) | null>;
  /** 아래 줄 왼쪽 끝에 두는 키 안내. */
  footHint?: ReactNode;
  /** 판이 옆에 열려 좁을 때 쪽 이동 줄을 짧게("1–50 / 312명"). */
  compactPager?: boolean;
  /** 아래 줄의 건수 글을 바꿀 때(예: "겹친 상품 2개 · 바코드 1개"). 함수면 지금 쪽의 처음·끝 번호와 전체 건수를 받는다(짧은 줄에서는 쓰지 않는다). */
  countText?: CountText;
  /** 아래 줄의 건수와 쪽 단추 사이(한 쪽 줄 수 고르기 등). 짧은 줄에서는 숨긴다. */
  footExtra?: ReactNode;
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

/**
 * 칸 내용을 그린다. flexRender는 cell 함수를 컴포넌트로 그려서, 칸 정의를 새로 만들 때마다(고른 줄이 바뀔 때 등) 칸을 통째로 지우고
 * 다시 그린다. 그러면 칸 안의 고르기 네모나 단추에 있던 초점이 사라지므로 함수로 불러 내용만 바꾼다. 그래서 cell·header 안에서는 훅을 쓰지 않는다.
 */
function render<C extends object>(def: ReactNode | ((ctx: C) => ReactNode), ctx: C): ReactNode {
  return typeof def === "function" ? def(ctx) : def;
}

/** 다시 받는 중임을 알리는 가는 줄. 보던 것은 그대로 두고 맨 위에만 흐른다. */
export function RefreshBar({ className }: { className: string }) {
  return (
    <div role="status" aria-label="새로 불러오는 중" className={cn("inset-x-0 top-0 left-0 z-20 -mb-0.5 h-0.5 overflow-hidden bg-mint", className)}>
      <div className="progress-bar h-full w-1/3 animate-[progress_1.1s_linear_infinite] bg-forest" />
    </div>
  );
}

const alignClass = { left: "text-left", right: "text-right", center: "text-center" } as const;

export function DataTable<T>({
  label,
  columns,
  data,
  getRowId,
  initialSorting = [],
  onSorted,
  loading = false,
  refreshing = false,
  stale = false,
  empty = "표시할 내용이 없어요.",
  pageSize = PAGE_SIZE,
  unit = "건",
  isSelected,
  pageResetKey,
  fill = false,
  onOpenRow,
  onMoveRow,
  rowNav = !!onOpenRow,
  onRowKey: onKeyFirst,
  savedList,
  closeGaps = false,
  outdated = false,
  tableClass,
  sideScroll,
  rowClass,
  focusRowsRef,
  footHint,
  compactPager = false,
  countText,
  footExtra,
  server,
}: DataTableProps<T>) {
  const [localSorting, setSorting] = useState<SortingState>(initialSorting);
  useEffect(() => onSorted?.(localSorting), [onSorted, localSorting]);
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
    // 어느 열이든 처음 누르면 오름차순(▲), 다시 누르면 내림차순(▼)이고 그 둘만 오간다(처음 순서로 풀리지 않는다).
    sortDescFirst: false,
    enableSortingRemoval: false,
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
  // 열 폭을 정한 표는 줄이 늘어 스크롤 막대가 생겨도 열이 밀리지 않게 늘 상자 폭(100cqw)이고, 막대는 맨 끝의 빈자리를 덮는다(창구의 CartTable과 같다).
  // 막대 자리를 비워 두면(scrollbar-gutter) 줄의 바탕색이 그 앞에서 끊긴다.
  const steady = fill && !!tableClass?.includes("table-fixed");
  const colCount = table.getVisibleLeafColumns().length + (steady ? 1 : 0);
  // 끝 열이 창 폭마다 달라(숨는 열이 있다) 여백을 열에 두지 않고 빈 칸 하나로 둔다. 글이 막대에 붙지 않는다.
  const pad = steady && <td aria-hidden className="w-2 p-0" />;

  // 쪽·줄 수·정렬·거르기를 바꾸면 맨 윗줄부터 보인다(넘기던 자리에 그대로 있으면 앞줄을 놓친다). 처음 그릴 때는 그대로.
  const scrollRef = useRef<HTMLDivElement>(null);
  const view = `${String(pageResetKey)}/${pageIndex}/${pageSize}/${JSON.stringify(sorting)}`;
  const shownView = useRef(view);
  useLayoutEffect(() => {
    if (shownView.current === view) return;
    shownView.current = view;
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [view]);

  // 줄 옮기기: Tab으로는 표에 한 번만 들어오고(고른 줄, 없으면 첫 줄), 안에서는 ↑↓로 옮긴다.
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  const pageRows = loading ? [] : table.getRowModel().rows;
  useSavedRows(savedList, bodyRef, refreshing, stale || loading);
  const beforeRemoval = useRowsClosing(closeGaps, bodyRef, pageRows.map((r) => r.id), `${String(pageResetKey)}/${pageIndex}/${JSON.stringify(sorting)}/${loading}/${outdated}`);
  const [activeId, setActiveId] = useState<string | null>(null);
  const tabStop = !rowNav
    ? null
    : (pageRows.find((r) => r.id === activeId)?.id ?? pageRows.find((r) => isSelected?.(r.original))?.id ?? pageRows[0]?.id ?? null);
  // 줄 단추를 한 줄에만 보이려고, 마우스와 키보드 가운데 마지막에 쓴 쪽을 적어 둔다(styles.css의 row-buttons). 마우스를 움직일 때마다 표를 다시 그리지 않게 바로 적는다.
  const lastUsed = (key: boolean) => bodyRef.current?.toggleAttribute("data-by-key", key);
  const ifByKey = () => openedByKey() && lastUsed(true);
  // 마우스 쪽일 때는 올라간 줄의 단추만 보인다. 다른 줄의 단추에 초점이 남거나 돌아오면, 안 보이는 단추가 Enter를 받지 않게 초점을 그 줄로 옮긴다.
  const over = useRef<Node | null>(null);
  const byMouse = (el: EventTarget | null) => {
    over.current = el as Node | null;
    const at = document.activeElement;
    const row = bodyRef.current?.contains(at) && at?.closest(".row-buttons") ? at.closest<HTMLElement>("tr[data-row]") : null;
    if (row && !row.contains(over.current)) row.focus({ preventScroll: true });
    lastUsed(false);
  };
  const focusRow = (i: number) => bodyRef.current?.querySelectorAll<HTMLElement>("tr[data-row]")[i]?.focus();
  useEffect(() => {
    if (!focusRowsRef) return;
    focusRowsRef.current = (id) => {
      const all = [...(bodyRef.current?.querySelectorAll<HTMLElement>("tr[data-row]") ?? [])];
      const el = id === undefined ? all[0] : all.find((r) => r.dataset.row === id);
      el?.focus();
      return !!el;
    };
    return () => {
      focusRowsRef.current = null;
    };
  }, [focusRowsRef]);
  const onRowKey = (e: KeyboardEvent<HTMLTableRowElement>, i: number, row: T) => {
    if (e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    onKeyFirst?.(e, row);
    if (e.defaultPrevented) return;
    const to = e.key === "ArrowDown" ? i + 1 : e.key === "ArrowUp" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? pageRows.length - 1 : null;
    if (to !== null) {
      e.preventDefault();
      if (to >= 0 && to < pageRows.length) {
        focusRow(to);
        if (to !== i) onMoveRow?.(pageRows[to]!.original);
      }
    } else if (e.key === "Enter" && onOpenRow) {
      e.preventDefault();
      // 누르고 있어 되풀이된 Enter로 연 것을 또 열지 않는다.
      if (!e.repeat) onOpenRow(row);
    }
  };

  return (
    <BeforeChange {...beforeRemoval}>
      <div className={cn("overflow-hidden rounded-panel bg-surface shadow-card", fill && "flex min-h-0 flex-1 flex-col", steady && "@container")}>
        <div
          ref={scrollRef}
          className={cn(
            "relative",
            fill && "min-h-0 flex-1 overflow-y-auto overscroll-contain",
            steady ? cn("overflow-x-hidden bg-[linear-gradient(var(--surface2)_42px,transparent_42px)]", sideScroll) : "overflow-x-auto",
          )}
        >
          {refreshing && !loading && <RefreshBar className="sticky" />}
          {/* 나눔 선은 줄(tr)에 긋는다. border-collapse면 줄이 움직일 때 표에 남고, 칸마다 그으면 칸이 옮겨 갈 때 끊긴다. */}
          <table className={cn(steady ? "w-[100cqw]" : "w-full", "border-separate border-spacing-0 text-[14.5px]", tableClass)} aria-label={label} aria-busy={loading || refreshing || undefined}>
            <thead className={cn(fill && "sticky top-0 z-10")}>
              {table.getHeaderGroups().map((hg) => (
                <tr key={hg.id} className="bg-surface2">
                  {hg.headers.map((h) => {
                    const meta = h.column.columnDef.meta;
                    const align = alignClass[meta?.align ?? "left"];
                    const sorted = h.column.getIsSorted();
                    const canSort = h.column.getCanSort();
                    const content = h.isPlaceholder ? null : render(h.column.columnDef.header, h.getContext());
                    return (
                      <th
                        key={h.id}
                        scope="col"
                        aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : canSort ? "none" : undefined}
                        // 여러 줄을 위로 맞춘 표에서도 제목은 가운데에. 손가락용으로 키운 정렬 단추가 있으면 어긋나 보인다.
                        className={cn("h-[42px] px-4 align-middle! text-[13px] font-bold whitespace-nowrap touch:py-0!", sorted ? "text-forest" : "text-mut", align, meta?.className)}
                      >
                        {canSort ? (
                          <button
                            type="button"
                            onClick={h.column.getToggleSortingHandler()}
                            className={cn(
                              "group -mx-1.5 inline-flex items-center gap-1 align-middle rounded-key px-1.5 py-0.5 touch:py-3 font-bold hover:bg-fill hover:text-forest",
                              meta?.align === "right" && "flex-row-reverse",
                            )}
                          >
                            <span>{content}</span>
                            {/* 정렬한 열만 ▲·▼. 정렬하지 않은 열은 마우스·초점이 갈 때만 흐리게 보여 누를 수 있다고 알린다. */}
                            <span
                              aria-hidden
                              className={cn(
                                // 정렬을 바꿔도 열 너비가 움직이지 않게 자리를 같게 둔다.
                                "w-[22px] text-left text-[11px]",
                                sorted ? "text-forest" : "text-mut opacity-0 group-hover:opacity-60 group-focus-visible:opacity-60",
                              )}
                            >
                              {sorted === "asc" ? "▲" : sorted === "desc" ? "▼" : "▲▼"}
                            </span>
                          </button>
                        ) : (
                          // 정렬 단추가 있는 칸과 글자 높이를 맞춘다.
                          content && <span className="inline-flex items-center py-0.5 align-middle">{content}</span>
                        )}
                      </th>
                    );
                  })}
                  {pad}
                </tr>
              ))}
            </thead>
            <tbody
              ref={bodyRef}
              {...(rowNav
                ? {
                    onKeyDownCapture: ifByKey,
                    // 찾기 칸의 ↓나 키보드로 닫은 창에서 돌아온 때도 키보드로 고른 것이다.
                    onFocus: () => (openedByKey() ? lastUsed(true) : byMouse(over.current)),
                    onMouseDown: (e: { target: EventTarget }) => byMouse(e.target),
                    // ↑↓로 표가 넘어가 멈춘 마우스 밑의 줄이 바뀐 것은 마우스를 쓴 것이 아니다(움직인 거리가 0이다).
                    onMouseMove: ({ nativeEvent: e }: { nativeEvent: MouseEvent }) => (e.movementX === 0 && e.movementY === 0) || byMouse(e.target),
                    // 키보드로 고르고 있을 때 마우스가 표를 벗어난 것은 그대로 둔다.
                    onMouseLeave: () => (bodyRef.current?.hasAttribute("data-by-key") ? (over.current = null) : byMouse(null)),
                  }
                : {})}
            >
              {loading ? (
                Array.from({ length: 5 }, (_, i) => (
                  <tr key={i}>
                    <td colSpan={colCount} className="h-[50px] border-t border-line2 px-4">
                      <span className="block h-3 w-2/3 animate-pulse rounded-key bg-fillh" />
                    </td>
                  </tr>
                ))
              ) : pageRows.length === 0 ? (
                <tr>
                  <td colSpan={colCount} className="border-t border-line2 px-4 text-center text-mut">
                    {typeof empty === "string" ? <EmptyState title={empty} /> : <div className="py-12">{empty}</div>}
                  </td>
                </tr>
              ) : (
                pageRows.map((row, i) => (
                  <tr
                    key={row.id}
                    className={cn(
                      "shadow-[inset_0_1px_0_var(--line2)]",
                      isSelected?.(row.original) ? "bg-sprout" : "hover:bg-off",
                      onOpenRow && "cursor-pointer",
                      // 글쇠는 초점이 있는 줄에 움직인다. 마우스로 누른 줄은 테두리가 없으니 고른 줄의 바탕으로 보인다.
                      rowNav && "scroll-mt-[42px] focus:not-focus-visible:bg-sprout focus-visible:outline-[2.5px] focus-visible:-outline-offset-3 focus-visible:outline-pine",
                      rowClass?.(row.original),
                    )}
                    aria-selected={isSelected ? isSelected(row.original) : undefined}
                    {...(rowNav
                      ? {
                          "data-row": row.id,
                          // Tab으로 들어오는 줄. 이 줄의 단추만 Tab으로 이어 갈 수 있다(styles.css의 row-buttons).
                          "data-active": row.id === tabStop ? "" : undefined,
                          tabIndex: row.id === tabStop ? 0 : -1,
                          onFocus: () => setActiveId(row.id),
                          onKeyDown: (e: KeyboardEvent<HTMLTableRowElement>) => onRowKey(e, i, row.original),
                        }
                      : {})}
                    {...(onOpenRow
                      ? {
                          onClick: (e: { target: EventTarget }) => {
                            if (e.target instanceof Element && e.target.closest("button, a, input, select, textarea, label")) return;
                            // 글자를 끌어 고르는 중이면 열지 않는다(전화번호 복사 등).
                            if (window.getSelection()?.toString()) return;
                            onOpenRow(row.original);
                          },
                        }
                      : {})}
                  >
                    {row.getVisibleCells().map((cell) => {
                      const meta = cell.column.columnDef.meta;
                      return (
                        <td key={cell.id} data-col={savedList && cell.column.id} className={cn("h-[50px] px-4 py-1.5", alignClass[meta?.align ?? "left"], meta?.className)}>
                          {render(cell.column.columnDef.cell, cell.getContext())}
                        </td>
                      );
                    })}
                    {pad}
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
          hint={footHint}
          compact={compactPager}
          countText={countText}
          extra={footExtra}
          onPage={(i) => table.setPageIndex(i)}
          hidden={loading}
        />
      </div>
    </BeforeChange>
  );
}

/**
 * 초점이 있던 줄이 목록에서 빠지면(저장해서 거르기에 맞지 않게 된 줄 등) 그 자리에 온 줄로 초점을 옮긴다. 줄이 하나도 없으면 orElse(찾기 칸)로.
 * view는 그 목록을 물은 조건. 조건이 바뀌어 달라진 것은 자리를 이어 쓰지 않는다. 돌려주는 함수는 빠진 줄의 자리에 온 줄을 찾는다(판을 닫을 때).
 */
export function useRowPlace(list: RefObject<HTMLElement | null>, ids: readonly string[], view: string, orElse: () => void) {
  const places = useRef({ view, at: new Map<string, number>() });
  /** 마지막으로 초점이 간 줄. 다른 곳으로 옮겼으면 null. */
  const focused = useRef<string | null>(null);
  useEffect(() => {
    const onFocus = (e: FocusEvent) => {
      focused.current = e.target instanceof HTMLElement && list.current?.contains(e.target) ? (e.target.dataset.row ?? null) : null;
    };
    document.addEventListener("focusin", onFocus);
    return () => document.removeEventListener("focusin", onFocus);
  }, [list]);
  const inPlaceOf = (id: string): HTMLElement | undefined => {
    const i = places.current.at.get(id);
    const rows = list.current?.querySelectorAll<HTMLElement>("tr[data-row]");
    return i === undefined || !rows ? undefined : rows[Math.min(i, rows.length - 1)];
  };
  const key = ids.join();
  useLayoutEffect(() => {
    if (places.current.view !== view) places.current = { view, at: new Map() };
    ids.forEach((id, i) => places.current.at.set(id, i));
    const was = focused.current;
    if (was === null || ids.includes(was) || document.activeElement !== document.body) return;
    const row = inPlaceOf(was);
    if (row) row.focus();
    else orElse();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, view]);
  return inPlaceOf;
}

/** 줄이 빠질 때: 빠지는 줄은 옅어지는 그림만 남고, 아래 줄이 있던 자리에서 올라온다. view가 바뀐 것(거르기·정렬·쪽)은 그냥 바뀐다. */
function useRowsClosing(on: boolean, body: RefObject<HTMLElement | null>, ids: readonly string[], view: string) {
  const key = ids.join();
  const before = useRef<{ rows: Map<string, number>; cols: number[]; width: number } | null>(null);
  const shown = useRef({ view, ids });
  const rowsOf = () => [...(body.current?.querySelectorAll<HTMLTableRowElement>("tr[data-row]") ?? [])];
  const colsOf = () => [...(body.current?.closest("table")?.querySelectorAll("th") ?? [])].map((th) => th.getBoundingClientRect().left);
  const widthOf = () => body.current?.closest("table")?.parentElement?.clientWidth ?? 0;
  useLayoutEffect(() => {
    shown.current = { view, ids };
    const was = before.current;
    before.current = null;
    if (!was) return;
    // 가장 긴 글이 빠지면 칸의 자리도 달라진다. 줄과 같은 시간·곡선으로 옮겨 간다.
    // 판이 함께 닫혀 표의 폭이나 칸이 달라졌으면 판을 여닫는 쪽(SplitView)이 잇는다. 좁던 때의 줄을 겹쳐 두면 글이 두 겹이 된다.
    const left = colsOf();
    if (left.length !== was.cols.length || was.width !== widthOf()) return clearLeaving(body.current!.closest("table")!.parentElement);
    const cols = left.map((x, i) => was.cols[i]! - x);
    const box = body.current!.closest("table")!.parentElement!;
    const fits = box.style.overflowX === "hidden" || box.scrollWidth <= box.clientWidth;
    const moves: Animation[] = [];
    for (const row of [body.current!.closest("table")!.tHead?.rows[0], ...rowsOf()])
      cols.forEach((dx, i) => {
        const a = Math.abs(dx) > 0.5 && play(row?.cells[i], [{ transform: `translateX(${dx}px)` }, { transform: "none" }], DUR.move, EASE_MOVE);
        if (a) moves.push(a);
      });
    // 칸이 표 밖에서부터 옮겨 오는 동안 가로 스크롤 막대가 번쩍 나타났다 사라지지 않게. 본래 넘쳐서 넘기던 표는 그대로 둔다.
    if (moves.length > 0 && fits) holdSide(box, moves.at(-1)!);
    for (const row of rowsOf()) {
      const top = row.getBoundingClientRect().top;
      const dy = (was.rows.get(row.dataset.row!) ?? top) - top;
      if (Math.abs(dy) > 0.5) play(row, [{ transform: `translateY(${dy}px)` }, { transform: "none" }], DUR.move, EASE_MOVE);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, view]);
  return {
    of: on ? key : "",
    onChange: () => {
      if (!on || shown.current.view !== view) return;
      const now = new Set(ids);
      const rows = rowsOf();
      if (!rows.some((r) => !now.has(r.dataset.row!))) return;
      // 새 줄이 끝에 채워진 것까지만. 위에 끼었으면(방금 추가한 것) 빠진 자리를 메우는 것이 아니라 목록이 달라진 것이다.
      const old = new Set(rows.map((r) => r.dataset.row!));
      const firstNew = ids.findIndex((id) => !old.has(id));
      if (firstNew >= 0 && ids.slice(firstNew).some((id) => old.has(id))) return;
      before.current = { rows: new Map(rows.map((r) => [r.dataset.row!, r.getBoundingClientRect().top])), cols: colsOf(), width: widthOf() };
      for (const r of rows) if (!now.has(r.dataset.row!)) leaveRow(r, DUR.move);
    },
  };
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
  hint,
  compact,
  countText,
  extra,
  onPage,
  hidden,
}: {
  total: number;
  pageIndex: number;
  pageCount: number;
  pageSize: number;
  unit: string;
  hint?: ReactNode;
  compact: boolean;
  countText?: CountText;
  extra?: ReactNode;
  onPage: (i: number) => void;
  hidden: boolean;
}) {
  // 누르던 단추가 꺼지면(끝 쪽에 닿음) 초점이 사라지니 지금 쪽 번호로 옮긴다.
  const nav = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const at = document.activeElement;
    if (at instanceof HTMLButtonElement && at.disabled && nav.current?.contains(at)) nav.current.querySelector<HTMLElement>('[aria-current="page"]')?.focus();
  }, [pageIndex, pageCount]);
  if (hidden) return null;
  const from = total === 0 ? 0 : pageIndex * pageSize + 1;
  const to = Math.min(total, (pageIndex + 1) * pageSize);
  const first = pageIndex === 0;
  const last = pageIndex >= pageCount - 1;
  return (
    <nav ref={nav} aria-label="쪽 이동" className="flex min-h-[50px] shrink-0 flex-wrap items-center justify-between gap-3 border-t border-line py-2 pr-3 pl-4 text-[13.5px]">
      {/* 키 안내는 남는 자리에 다 들어갈 때만 보인다. 모자라면 가려진 둘째 줄로 넘어가, 쪽 단추를 아래로 밀지 않는다. */}
      {hint && !compact && (
        <div className="flex h-[24px] min-w-0 flex-1 flex-wrap content-start overflow-hidden text-mut max-xl:hidden touch:hidden">
          <span aria-hidden className="h-full w-px" />
          <div className="h-full leading-[24px] whitespace-nowrap">{hint}</div>
        </div>
      )}
      <p className="num text-mut">
        {countText && typeof countText !== "function" ? (
          countText
        ) : compact ? (
          <>
            {formatCount(from)}–{formatCount(to)} / {formatCount(total)}
            {unit}
          </>
        ) : typeof countText === "function" ? (
          countText({ from, to, total })
        ) : (
          <>
            모두 <strong className="font-semibold text-ink">{formatCount(total)}</strong>
            {unit}
            {total > pageSize && (
              <>
                {" "}
                중 {formatCount(from)}–{formatCount(to)} · 한 쪽에 {formatCount(pageSize)}
                {unit}
              </>
            )}
          </>
        )}
      </p>
      {!compact && extra}
      {pageCount > 1 && (
        <div className="ml-auto flex flex-wrap items-center gap-0.5">
          <IconButton icon="first" label="맨 처음" disabled={first} onClick={() => onPage(0)} />
          <IconButton icon="left" label="이전 쪽" disabled={first} onClick={() => onPage(pageIndex - 1)} />
          {pageWindow(pageIndex, pageCount).map((p) => (
            <button
              key={p}
              type="button"
              aria-label={`${p + 1}쪽`}
              aria-current={p === pageIndex ? "page" : undefined}
              className={cn(
                "num inline-flex h-[34px] min-w-[34px] items-center justify-center rounded-ctl-sm px-1.5 touch:h-11 touch:min-w-11 transition-colors duration-150 ease-out",
                p === pageIndex ? "bg-forest font-extrabold text-on" : "font-semibold text-mut hover:bg-fill hover:text-forest",
              )}
              onClick={() => onPage(p)}
            >
              {p + 1}
            </button>
          ))}
          <IconButton icon="right" label="다음 쪽" disabled={last} onClick={() => onPage(pageIndex + 1)} />
          <IconButton icon="last" label="맨 끝" disabled={last} onClick={() => onPage(pageCount - 1)} />
          {!compact && <span className="num ml-2.5 text-mut">{formatCount(pageCount)}쪽</span>}
        </div>
      )}
    </nav>
  );
}
