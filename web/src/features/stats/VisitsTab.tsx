import type { ColumnDef } from "@tanstack/react-table";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { exportVisits, handlerOf, statsKey, useVisitDay, useVisitList, type VisitRow, type VisitSort } from "../../api/stats";
import { Button } from "../../components/Button";
import { DataTable } from "../../components/DataTable";
import { DateRangePicker, type DateRange } from "../../components/DateRangePicker";
import { EmptyState } from "../../components/EmptyState";
import { ErrorBox } from "../../components/ErrorBox";
import { Kbd } from "../../components/Kbd";
import { Note } from "../../components/Note";
import { Segmented } from "../../components/Segmented";
import { SidePanel, SplitView } from "../../components/SidePanel";
import { Tag } from "../../components/Tag";
import { toastError, toastInfo, toastSuccess } from "../../components/toast";
import { cn } from "../../lib/cn";
import { formatDateTime, formatDay, todayKst } from "../../lib/format";
import { josa } from "../../lib/josa";
import { maxWidthQuery } from "../../lib/textSize";
import { useSlashFocus } from "../../lib/useSlashFocus";
import { download, visitSheet } from "./exports";
import { ActiveSearch, countOf, ExportButton, FieldSelect, PageSizeSelect, SearchField, StateCard, ToolEnd, ToolRow, useClampPage, useListState } from "./ListControls";
import { EXPORT_FAILED, withFallback } from "./messages";
import { fullRangeText, shortDay, shortDayWeek, VISIT_RANGES, visitRange } from "./periods";
import { PanelSkeleton, pickRange } from "./ProvisionsTab";
import { ReceivedItems } from "./ReceivedItems";

const FIELDS = [
  { id: "name", label: "고객명" },
  { id: "birth", label: "생년월일" },
  { id: "dates", label: "방문일" },
];

/** 고른 날짜 조각: 어느 고객 줄의 며칠. */
interface Chip {
  key: string;
  day: string;
}

/** 이용자별 방문 일자(REC-06)와 방문한 날 보기(REC-07). */
export function VisitsTab({ manager }: { manager: boolean }) {
  const navigate = useNavigate();
  const today = todayKst();
  const [range, setRange] = useState<DateRange>(() => visitRange("thisFiscal"));
  const s = useListState<VisitSort>([...statsKey, "visits"], "name");
  const inverted = range.from > range.to;
  const list = useVisitList({ ...range, ...s.search, sort: s.sort.id, dir: s.sort.dir, page: s.page, pageSize: s.pageSize }, !inverted);
  const data = inverted ? undefined : list.data;
  useClampPage(data, s.page, s.setPage);
  const rows = data?.visits;
  const searchRef = useRef<HTMLInputElement>(null);
  const focusRows = useRef<((id?: string) => boolean | void) | null>(null);
  useSlashFocus(searchRef);
  const [exporting, setExporting] = useState(false);

  /** ←→로 옮긴 날짜 조각. 판이 열려 있으면 그날이 판에 보인다. */
  const [cursor, setCursor] = useState<Chip | null>(null);
  const [open, setOpen] = useState<{ row: VisitRow; day: string } | null>(null);
  const openRow = open && (rows?.find((r) => r.key === open.row.key) ?? open.row);
  const day = useVisitDay(open?.row.customerId ?? null, open?.day ?? null);

  // 판을 닫고 초점을 옮기기 전에 다른 날을 열면 앞의 옮기기는 하지 않는다(뒤늦게 초점을 빼앗지 않게).
  const refocus = useRef(0);
  const show = (row: VisitRow, d: string) => {
    cancelAnimationFrame(refocus.current);
    setCursor({ key: row.key, day: d });
    setOpen({ row, day: d });
  };
  const close = () => {
    const key = open?.row.key;
    setOpen(null);
    // 판이 사라진 뒤(좁은 창에서는 목록이 다시 보인 뒤)에 옮긴다.
    refocus.current = requestAnimationFrame(() => {
      if (!key || !focusRows.current?.(key)) searchRef.current?.focus();
    });
  };
  const changeRange = (r: DateRange) => {
    setRange(r);
    setOpen(null);
    setCursor(null);
    s.resetForPeriod();
  };

  /** 그 줄에서 n칸 옮긴 날짜. 아직 고른 조각이 없으면 →는 첫 날짜, ←는 끝 날짜. */
  const step = (row: VisitRow, at: string | undefined, n: 1 | -1): string | undefined => {
    const i = at === undefined ? -1 : row.dates.indexOf(at);
    if (i < 0) return n === 1 ? row.dates[0] : row.dates.at(-1);
    return row.dates[i + n];
  };

  // 앞날 것이 아직 보이는 동안에는 Enter로 그 제공을 열지 않는다.
  const provisions = day.isPlaceholderData ? undefined : day.data;
  const openProvision = (id: number) => open && void navigate(`/records/${id}`, { state: { day: open.day } });

  // 판이 열린 동안의 키. 초점이 목록에 있어도 판에 있어도 같게 듣는다.
  const latest = useRef({ open, openRow, provisions, show, step, openProvision });
  useEffect(() => {
    latest.current = { open, openRow, provisions, show, step, openProvision };
  });
  const isOpen = open !== null;
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      const t = e.target;
      if (t instanceof Element && t.closest("input, select, textarea, [role=tablist]")) return;
      // 위에 창(날짜별 보기, 달력)이 떠 있으면 초점이 어디에 있든 판의 키가 아니다.
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      const v = latest.current;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        const next = v.step(v.openRow!, v.open!.day, e.key === "ArrowRight" ? 1 : -1);
        if (next) v.show(v.openRow!, next);
      } else if (e.key === "Enter" && !e.repeat && !(t instanceof Element && t.closest("button, a"))) {
        const first = v.provisions?.[0];
        if (first) {
          e.preventDefault();
          v.openProvision(first.id);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen]);

  const onRowKey = (e: ReactKeyboardEvent<HTMLTableRowElement>, row: VisitRow) => {
    if (open) {
      if (e.key === "Enter" && row.key === open.row.key) {
        // 이미 열린 줄: '제공 내역에서 열기'. 처리는 위의 창 전체 키가 한다.
        e.preventDefault();
        const first = e.repeat ? undefined : provisions?.[0];
        if (first) openProvision(first.id);
      }
      return;
    }
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const next = step(row, cursor?.key === row.key ? cursor.day : undefined, e.key === "ArrowRight" ? 1 : -1);
      if (next) setCursor({ key: row.key, day: next });
    }
  };

  const openChip = open ? { key: open.row.key, day: open.day } : null;
  const columns = useMemo<ColumnDef<VisitRow>[]>(() => {
    const narrow = openChip !== null;
    const name = (r: VisitRow) => (r.name === null ? <span className="text-mut">지워진 고객</span> : <b className="block truncate font-bold">{r.name}</b>);
    const chips = (r: VisitRow) => (
      <ul className="flex flex-wrap gap-1.5 py-1" aria-label={`방문 ${r.dates.length}번`}>
        {r.dates.map((d) => {
          const on = openChip?.key === r.key && openChip.day === d;
          const at = !on && cursor?.key === r.key && cursor.day === d;
          return (
            <li key={d}>
              <button
                type="button"
                // 키보드로는 줄에서 ←→로 옮긴다. Tab이 날짜마다 멈추지 않게 뺀다.
                tabIndex={-1}
                aria-pressed={on}
                aria-label={`${formatDay(d)} 받은 것 보기`}
                // 초점은 단추가 아니라 줄에 둔다. 그래야 누른 뒤에도 ←→·Enter가 이어진다.
                onClick={(e) => {
                  e.currentTarget.closest("tr")?.focus({ preventScroll: true });
                  latest.current.show(r, d);
                }}
                className={cn(
                  "num rounded-tag px-[9px] py-[3px] text-[13px] whitespace-nowrap transition-colors duration-150 ease-out",
                  on ? "bg-forest font-bold text-on" : "bg-fill hover:bg-btnp",
                  at && "shadow-[inset_0_0_0_2px_var(--pine)]",
                )}
              >
                {formatDay(d)}
              </button>
            </li>
          );
        })}
      </ul>
    );
    const dates: ColumnDef<VisitRow> = {
      id: "dates",
      accessorFn: (r) => r.dates[0],
      header: "방문일",
      cell: ({ row }) => chips(row.original),
    };
    if (narrow)
      return [
        {
          id: "name",
          accessorFn: (r) => r.name,
          header: "고객",
          meta: { className: "w-[170px] whitespace-nowrap max-[1359px]:w-[132px]" },
          cell: ({ row }) => (
            <>
              {name(row.original)}
              <span className="num mt-0.5 block text-[12.5px] text-mut">{formatDay(row.original.birth)}</span>
            </>
          ),
        },
        dates,
      ];
    return [
      { id: "name", accessorFn: (r) => r.name, header: "고객", meta: { className: "w-[170px] whitespace-nowrap" }, cell: ({ row }) => name(row.original) },
      { id: "birth", accessorFn: (r) => r.birth, header: "생년월일", meta: { className: "w-[150px] whitespace-nowrap" }, cell: ({ row }) => <span className="num text-mut">{formatDay(row.original.birth)}</span> },
      dates,
    ];
    // openChip은 매번 새로 만들어지므로 값으로 본다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openChip?.key, openChip?.day, cursor]);

  async function doExport() {
    if (exporting || inverted) return;
    setExporting(true);
    try {
      const all = await exportVisits({ ...range, ...s.flush(), sort: s.sort.id, dir: s.sort.dir });
      if (!all.length) toastInfo("내려받을 방문 기록이 없어요.");
      else {
        const sheet = visitSheet(all);
        await download(sheet);
        toastSuccess(`${sheet.filename}를 내려받았어요.`);
      }
    } catch (err) {
      toastError(withFallback(err, EXPORT_FAILED));
    } finally {
      setExporting(false);
    }
  }

  const quicks = VISIT_RANGES.map((q) => ({ ...q, ...visitRange(q.id, today) }));
  const quick = quicks.find((q) => q.from === range.from && q.to === range.to)?.id ?? "";

  let body: ReactNode;
  if (inverted)
    body = (
      <StateCard>
        <EmptyState title="기간을 다시 골라 주세요">
          {`시작일 ${josa(shortDay(range.from), "이/가")} 끝일 ${shortDay(range.to)}보다 늦어요.\n날짜를 고치거나 기간 바로 고르기를 눌러요.`}
        </EmptyState>
      </StateCard>
    );
  else if (list.isError)
    body = (
      <StateCard>
        <ErrorBox title="방문 기록을 불러오지 못했어요" onRetry={() => void list.refetch()} retrying={list.isFetching} />
      </StateCard>
    );
  else if (data && data.total === 0)
    body = (
      <StateCard busy={list.isFetching}>
        {data.asked.q ? (
          <EmptyState
            title={`${josa(`‘${data.asked.q}’`, "(으)로")} 찾은 방문 기록이 없어요`}
            action={
              <Button
                size="sm"
                onClick={() => {
                  s.resetSearch();
                  searchRef.current?.focus();
                }}
              >
                검색어 지우기
              </Button>
            }
          >
            검색어를 바꾸거나 기간을 다시 골라 보세요.
          </EmptyState>
        ) : (
          <EmptyState title="이 기간에는 방문 기록이 없어요">기간을 다시 골라 보세요.</EmptyState>
        )}
      </StateCard>
    );
  else
    body = (
      <DataTable
        fill
        label="이용자별 방문 일자"
        tableClass="table-fixed"
        columns={columns}
        data={rows}
        getRowId={(v) => v.key}
        loading={list.isPending}
        refreshing={list.isFetching && !list.isPending}
        pageSize={s.pageSize}
        unit="명"
        onOpenRow={(r) => {
          const d = cursor?.key === r.key ? cursor.day : r.dates[0];
          if (d) show(r, d);
        }}
        onRowKey={onRowKey}
        // 판이 열린 채 다른 고객 줄로 가면(↑↓·Home·End) 그 줄의 첫 날짜. 닫혀 있으면 앞 줄에서 고르던 조각의 테두리를 지운다.
        onMoveRow={(r) => (!open ? setCursor(null) : r.dates[0] && show(r, r.dates[0]))}
        isSelected={(r) => r.key === open?.row.key}
        focusRowsRef={focusRows}
        compactPager={isOpen}
        footHint={
          <span className="flex items-center gap-1">
            <Kbd keys={["↑", "↓"]} /> 줄 옮기기 · <Kbd keys={["←", "→"]} /> 날짜 옮기기 · <Kbd keys={["Enter"]} /> 그날 보기 · <Kbd keys={["/"]} /> 찾기
          </span>
        }
        countText={(r) => `${fullRangeText(data?.asked ?? range)} 방문한 ${manager ? "" : "지원 "}고객 ${countOf(r, "명")}`}
        footExtra={<PageSizeSelect state={s} />}
        server={{ total: data?.total ?? 0, pageIndex: s.page - 1, onPageChange: (i) => s.setPage(i + 1), sorting: s.sorting, onSortingChange: s.onSortingChange }}
      />
    );

  let panel: ReactNode = null;
  if (open) {
    const deleted = open.row.customerId === null;
    // 지워진 고객의 방문은 어느 제공의 것인지 이어진 정보가 없다.
    const found = deleted ? [] : day.data;
    // 앞날 것이 남아 있는 동안에는 건수도 "없어요"도 새 날의 것인 듯 적지 않는다.
    const waiting = !deleted && day.isPlaceholderData;
    panel = (
      <SidePanel
        title={`${open.row.name === null ? "지워진 고객" : `${open.row.name} 고객`} ${shortDayWeek(open.day, today)} 방문`}
        description={deleted ? "고객이 지워져 어느 제공인지 알 수 없어요." : waiting ? <span className="[animation:overlay-in_160ms_200ms_both]">불러오는 중…</span> : found ? `이날 제공 ${found.length}건` : day.isError ? undefined : "불러오는 중…"}
        onClose={close}
        // 목록에 초점을 그대로 두어 ←→·↑↓로 이어서 넘겨 본다. 목록이 가려지는 좁은 창에서만 판으로 옮긴다.
        initialFocus={() => {
          if (window.matchMedia(maxWidthQuery(1199)).matches) return document.querySelector<HTMLElement>(".side-panel");
          focusRows.current?.(open.row.key);
          return document.activeElement instanceof HTMLElement ? document.activeElement : null;
        }}
        footer={
          <>
            <span />
            <span className="flex items-center gap-2">
              <Button keys={["Esc"]} onClick={close}>
                닫기
              </Button>
              {found?.length === 1 && (
                <Button variant="primary" keys={["Enter"]} aria-disabled={waiting || undefined} onClick={() => !waiting && openProvision(found[0]!.id)}>
                  제공 내역에서 열기
                </Button>
              )}
            </span>
          </>
        }
      >
        {found === undefined ? (
          day.isError ? (
            <ErrorBox title="이날 받은 것을 불러오지 못했어요" onRetry={() => void day.refetch()} retrying={day.isFetching} />
          ) : (
            <PanelSkeleton />
          )
        ) : found.length === 0 && waiting ? (
          <PanelSkeleton />
        ) : found.length === 0 ? (
          <Note>{deleted ? "제공 기록이 남아 있으면 제공 내역에서 날짜로 찾을 수 있어요." : "이날 받은 것 기록이 없어요."}</Note>
        ) : (
          found.map((p, i) => (
            // 새 날의 것이 늦으면 앞날 것을 흐리게 둔다. 바로 오면(보통) 흐려지지 않는다.
            <section
              key={p.id}
              aria-label={`${formatDateTime(p.providedAt).slice(-5)} 제공`}
              aria-busy={waiting || undefined}
              className={cn("flex flex-col gap-2", i > 0 && "mt-2 border-t border-line2 pt-4", waiting && "opacity-50 transition-opacity delay-200")}
            >
              <div className="flex items-center gap-3 pt-1">
                <b className="num text-[26px] leading-tight font-extrabold text-forest">{formatDateTime(p.providedAt).slice(-5)}</b>
                <span className="text-[14px] text-mut">처리 {handlerOf(p) ?? "-"}</span>
                {p.lifelove && <Tag tone="green">생명사랑</Tag>}
                {found.length > 1 && (
                  <Button size="sm" className="ml-auto" keys={i === 0 ? ["Enter"] : undefined} aria-disabled={waiting || undefined} onClick={() => !waiting && openProvision(p.id)}>
                    제공 내역에서 열기
                  </Button>
                )}
              </div>
              <p className="text-[13px] font-bold text-mut">받은 것</p>
              <ReceivedItems provision={p} />
            </section>
          ))
        )}
      </SidePanel>
    );
  }

  return (
    <SplitView panel={panel}>
      <ToolRow>
        <SearchField state={s} inputRef={searchRef} focusRowsRef={focusRows} autoFocus />
        {isOpen ? <ActiveSearch state={s} fields={FIELDS} /> : <FieldSelect state={s} fields={FIELDS} />}
        <DateRangePicker value={range} onChange={changeRange} quicks={quicks} />
        {!isOpen && (
          <ToolEnd>
            <Segmented label="기간 바로 고르기" hideLabel value={quick} options={quicks.map((q) => ({ value: q.id as string, label: q.label }))} onChange={(id) => changeRange(pickRange(quicks, id))} />
            <ExportButton pending={exporting} disabled={!data?.total} onClick={() => void doExport()} />
          </ToolEnd>
        )}
      </ToolRow>
      {!manager && <Note className="shrink-0">지원 중인 고객의 방문 기록만 보여요.</Note>}
      {body}
      <p className="sr-only" aria-live="polite">
        {cursor && !isOpen ? `${formatDay(cursor.day)} 고름` : ""}
      </p>
    </SplitView>
  );
}
