import type { ColumnDef } from "@tanstack/react-table";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router";
import { ApiError } from "../../api/client";
import { alreadyRequested, deleteProvision, exportProvisions, goneMessage, handlerOf, provisionKey, refreshAfterProvisionChange, statsKey, useProvision, useProvisionList, type ProvisionRow, type ProvisionSort } from "../../api/stats";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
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
import { formatCount, formatDateTime, formatDay, todayKst } from "../../lib/format";
import { josa } from "../../lib/josa";
import { markSaved, useKeepSaved } from "../../lib/savedRows";
import { useSlashFocus } from "../../lib/useSlashFocus";
import { useAdminNav } from "../admin/useAdminNav";
import { download, provisionSheet } from "./exports";
import { ActiveSearch, countOf, ExportButton, FieldSelect, PageSizeSelect, SearchField, StateCard, ToolEnd, ToolRow, useClampPage, useListState } from "./ListControls";
import { DELETE_FAILED, EXPORT_FAILED, points, REQUESTED, withFallback } from "./messages";
import { QUICK_RANGES, quickRange, rangeText, shortDay } from "./periods";
import { ProvisionPanel, type DeleteAsk } from "./ProvisionPanel";

const FIELDS = [
  { id: "date", label: "제공일" },
  { id: "name", label: "고객명" },
  { id: "birth", label: "생년월일" },
  { id: "items", label: "받은 것" },
  { id: "handler", label: "처리자" },
];

/** 품목 줄들을 칸마다 한 줄씩. 품목이 둘 이상이면 아래에 소계. 칸끼리 줄 높이를 맞춘다. */
function Lines({ row, pick, total, right = false }: { row: ProvisionRow; pick: (it: ProvisionRow["items"][number]) => string; total?: string; right?: boolean }) {
  return (
    <ul className={cn(right && "num text-right")}>
      {row.items.map((it, i) => (
        <li key={i} className="h-[27px] truncate leading-[27px]">
          {pick(it)}
        </li>
      ))}
      {row.items.length > 1 && <li className="mt-[3px] h-[27px] border-t border-dashed border-line leading-[27px] font-extrabold text-forest">{total}</li>}
    </ul>
  );
}
const line = "leading-[27px]";
// 품목이 여럿이면 칸이 길어지므로 위에 맞추고, 한 줄짜리는 가운데로 보이게 위아래 여백을 준다.
const tall = "align-top py-[11px]!";
const top = `${tall} whitespace-nowrap`;

function CustomerName({ row }: { row: ProvisionRow }) {
  return (
    <span className={cn("flex items-center gap-2", line)}>
      <b className="max-w-36 truncate font-bold">{row.customerName}</b>
      {row.lifelove && <Tag tone="green">생명사랑</Tag>}
    </span>
  );
}

// 폭을 적지 않은 '받은 것'이 남는 자리를 갖는다. 좁은 창에서는 덜 중요한 칸부터 감춘다: 생년월일 → 비고 → 점수 → 처리자(모두 오른쪽 판에서 볼 수 있다).
const wideColumns: ColumnDef<ProvisionRow>[] = [
  { id: "date", accessorFn: (r) => r.providedAt, header: "제공일시", meta: { className: cn(top, "w-[170px]") }, cell: ({ row }) => <span className={cn("num", line)}>{formatDateTime(row.original.providedAt)}</span> },
  { id: "name", accessorFn: (r) => r.customerName, header: "고객", meta: { className: cn(top, "w-[190px] min-[1800px]:w-[230px]") }, cell: ({ row }) => <CustomerName row={row.original} /> },
  {
    id: "birth",
    header: "생년월일",
    enableSorting: false,
    meta: { className: cn(top, "w-[124px] min-[1800px]:w-[136px] max-[1559px]:hidden") },
    cell: ({ row }) => <span className={cn("num text-mut", line)}>{formatDay(row.original.customerBirth)}</span>,
  },
  {
    id: "items",
    header: "받은 것",
    enableSorting: false,
    meta: { className: tall },
    cell: ({ row }) => <Lines row={row.original} pick={(it) => it.name} total="소계" />,
  },
  {
    id: "qty",
    header: "수량",
    enableSorting: false,
    meta: { align: "right", className: cn(top, "w-[72px] min-[1800px]:w-[84px]") },
    cell: ({ row }) => <Lines row={row.original} right pick={(it) => formatCount(it.quantity)} total={formatCount(row.original.items.reduce((a, it) => a + it.quantity, 0))} />,
  },
  {
    id: "price",
    header: "점수",
    enableSorting: false,
    meta: { align: "right", className: cn(top, "w-[84px] min-[1800px]:w-[96px] max-[1279px]:hidden") },
    cell: ({ row }) => <Lines row={row.original} right pick={(it) => points(it.price)} total=" " />,
  },
  {
    id: "total",
    header: "합계",
    enableSorting: false,
    meta: { align: "right", className: cn(top, "w-[88px] min-[1800px]:w-[100px]") },
    cell: ({ row }) => <Lines row={row.original} right pick={(it) => points(it.price * it.quantity)} total={points(row.original.total)} />,
  },
  {
    id: "handler",
    accessorFn: (r) => handlerOf(r),
    header: "처리자",
    meta: { className: cn(top, "w-[130px] min-[1800px]:w-[160px] max-[1099px]:hidden") },
    cell: ({ row }) => <span className={cn("block truncate", line)} title={handlerOf(row.original) ?? undefined}>{handlerOf(row.original) ?? "-"}</span>,
  },
  {
    id: "note",
    header: "비고",
    enableSorting: false,
    meta: { className: cn(tall, "w-[190px] min-[1800px]:w-[262px] max-[1439px]:hidden") },
    // 두 줄까지 보이고 넘치면 줄인다. 전체는 오른쪽 판에서 본다.
    cell: ({ row }) =>
      row.original.note && (
        <span className="mt-[3px] line-clamp-2 text-[13.5px] leading-[1.45] break-words text-mut" title={row.original.note}>
          {row.original.note}
        </span>
      ),
  },
];

/** 판이 열렸을 때의 좁은 목록: 한 제공 = 한 줄. */
const brief = (r: ProvisionRow) => (r.items.length > 1 ? `${r.items[0]!.name} 외 ${r.items.length - 1}개` : (r.items[0]?.name ?? "-"));
const narrowColumns: ColumnDef<ProvisionRow>[] = [
  { id: "date", accessorFn: (r) => r.providedAt, header: "제공일시", meta: { className: "w-[170px] whitespace-nowrap" }, cell: ({ row }) => <ShortWhen iso={row.original.providedAt} /> },
  { id: "name", accessorFn: (r) => r.customerName, header: "고객", meta: { className: "whitespace-nowrap min-[1500px]:w-[190px] min-[1800px]:w-[230px]" }, cell: ({ row }) => <CustomerName row={row.original} /> },
  { id: "items", header: "받은 것", enableSorting: false, meta: { className: "max-[1499px]:hidden" }, cell: ({ row }) => <span className="block truncate">{brief(row.original)}</span> },
  { id: "total", header: "합계", enableSorting: false, meta: { align: "right", className: "w-[100px] max-[1349px]:hidden" }, cell: ({ row }) => <span className="num">{points(row.original.total)}</span> },
];

function ShortWhen({ iso }: { iso: string }) {
  const full = formatDateTime(iso);
  const day = todayKst(new Date(iso));
  return (
    <span className="num">
      <span className="text-mut">{shortDay(day)}</span> {full.slice(-5)}
    </span>
  );
}

/** 제공 내역(REC-01~04). 열린 제공은 주소(/records/:id)에 남는다. */
export function ProvisionsTab({ manager, openId }: { manager: boolean; openId: number | null }) {
  const qc = useQueryClient();
  const nav = useAdminNav("/records");
  const today = todayKst();
  // 방문 일자에서 연 제공이면 그날 목록부터(그 줄이 왼쪽에 보이게).
  const startDay = (useLocation().state as { day?: string } | null)?.day;
  const [range, setRange] = useState<DateRange>(() => (openId !== null && startDay ? { from: startDay, to: startDay } : quickRange("today")));
  const s = useListState<ProvisionSort>([...statsKey, "provisions"], "date", "desc");
  const inverted = range.from > range.to;
  const list = useProvisionList({ ...range, ...s.search, sort: s.sort.id, dir: s.sort.dir, page: s.page, pageSize: s.pageSize }, !inverted);
  useKeepSaved("provisions", !list.isSuccess);
  const data = inverted ? undefined : list.data;
  useClampPage(data, s.page, s.setPage);
  const rows = data?.provisions;

  const searchRef = useRef<HTMLInputElement>(null);
  const focusRows = useRef<((id?: string) => boolean | void) | null>(null);
  useSlashFocus(searchRef);
  const [exporting, setExporting] = useState(false);

  const changeRange = useCallback(
    (r: DateRange) => {
      setRange(r);
      s.resetForPeriod();
    },
    // resetForPeriod는 상태 설정 함수만 쓴다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // ── 오른쪽 판 ──
  const seed = rows?.find((r) => r.id === openId);
  const one = useProvision(openId, seed);
  const gone = one.isError ? goneMessage(one.error) : null;
  // 새로 받지 못해도(연결이 잠깐 끊김 등) 목록에 있는 줄이면 그 내용으로 보인다. 저장할 때 서버가 판 번호를 다시 본다.
  const opened = one.data?.provision ?? (gone ? undefined : seed);
  const open = (r: ProvisionRow) => r.id !== openId && nav.open(`/records/${r.id}`, openId !== null);
  const close = nav.close;

  // 주소로 바로 연 제공이 지금 기간 밖이면 그날로 옮겨, 왼쪽 목록에 그 줄이 보이게 한다(처음 한 번만).
  const arriving = useRef(openId);
  useEffect(() => {
    if (arriving.current === null || !opened) return;
    if (opened.id === arriving.current) {
      const day = todayKst(new Date(opened.providedAt));
      if (day < range.from || day > range.to) changeRange({ from: day, to: day });
    }
    arriving.current = null;
  }, [opened, range, changeRange]);

  // 닫으면 초점은 그 줄로(지웠으면 다음 줄로). 그 줄이 목록에 없으면 찾기 칸으로.
  const lastOpen = useRef(openId);
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    const was = lastOpen.current;
    lastOpen.current = openId;
    if (was === null || openId !== null) return;
    const id = focusNext.current ?? String(was);
    focusNext.current = null;
    if (!focusRows.current?.(id)) searchRef.current?.focus();
  }, [openId]);
  const neighbor = () => {
    const i = rows?.findIndex((r) => r.id === openId) ?? -1;
    const n = i < 0 ? undefined : (rows![i + 1] ?? rows![i - 1]);
    return n ? String(n.id) : null;
  };
  // 지우고 나면 목록을 다시 받은 뒤라, 다음 줄은 지우기 전에 알아 둔다.
  const nextRow = useRef<string | null>(null);
  if (rows?.some((r) => r.id === openId)) nextRow.current = neighbor();

  const latestClose = useRef(close);
  useEffect(() => {
    latestClose.current = close;
  });
  useEffect(() => {
    if (!gone) return;
    toastError(undefined, gone);
    latestClose.current();
    void refreshAfterProvisionChange(qc, openId ?? undefined);
  }, [gone, qc, openId]);

  // ── 지우기 ── 닫히는 동안에도 글이 비지 않게, 물은 것과 열림을 따로 둔다.
  const [ask, setAsk] = useState<DeleteAsk | null>(null);
  const [asking, setAsking] = useState(false);
  /** 지웠거나 요청해서 판이 닫혔을 때, 창이 사라진 뒤 초점을 둘 줄. */
  const landing = useRef<string | null>(null);
  async function doDelete() {
    const { provision: p, release, startOver } = ask!;
    try {
      const r = await deleteProvision(p.id, p.version);
      const removed = r.kind === "done";
      toastSuccess(removed ? "제공 내역을 지웠어요." : REQUESTED, "provision-delete");
      release();
      await refreshAfterProvisionChange(qc, removed ? p.id : undefined);
      landing.current = removed ? nextRow.current : String(p.id);
      focusNext.current = landing.current;
      close();
    } catch (err) {
      if (alreadyRequested(err)) {
        // 다른 자리에서 막 보낸 요청이다. 창에 알리고, 창을 닫으면 판에도 보이게 새로 받는다.
        void qc.invalidateQueries({ queryKey: provisionKey(p.id) });
        throw err;
      }
      const gone = goneMessage(err);
      if (!gone) throw withFallback(err, DELETE_FAILED);
      toastError(undefined, gone);
      if (err instanceof ApiError && err.code === "PROVISION_NOT_FOUND") landing.current = nextRow.current;
      await startOver(err);
    }
  }

  async function doExport() {
    if (exporting || inverted) return;
    setExporting(true);
    try {
      const search = s.flush();
      const all = await exportProvisions({ ...range, ...search, sort: s.sort.id, dir: s.sort.dir });
      if (!all.length) toastInfo("내려받을 제공 내역이 없어요.");
      else {
        const sheet = provisionSheet(all);
        await download(sheet);
        toastSuccess(`${sheet.filename}를 내려받았어요.`);
      }
    } catch (err) {
      toastError(withFallback(err, EXPORT_FAILED));
    } finally {
      setExporting(false);
    }
  }

  const quicks = QUICK_RANGES.map((q) => ({ ...q, ...quickRange(q.id, today) }));
  const quick = quicks.find((q) => q.from === range.from && q.to === range.to)?.id ?? "";
  const splitOpen = openId !== null && !gone;
  const clearSearch = () => {
    s.resetSearch();
    searchRef.current?.focus();
  };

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
        <ErrorBox title="제공 내역을 불러오지 못했어요" onRetry={() => void list.refetch()} retrying={list.isFetching} />
      </StateCard>
    );
  else if (data && data.total === 0)
    body = (
      <StateCard busy={list.isFetching}>
        {data.asked.q ? (
          <EmptyState
            title={`${josa(`‘${data.asked.q}’`, "(으)로")} 찾은 제공 내역이 없어요`}
            action={
              <Button size="sm" onClick={clearSearch}>
                검색어 지우기
              </Button>
            }
          >
            검색어를 바꾸거나 기간을 다시 골라 보세요.
          </EmptyState>
        ) : (
          <EmptyState title="이 기간에 제공 내역이 없어요">기간을 다시 골라 보세요. 주말·공휴일엔 제공이 없어요.</EmptyState>
        )}
      </StateCard>
    );
  else
    body = (
      <DataTable
        fill
        label="제공 내역"
        tableClass={cn("table-fixed", !splitOpen && "min-w-[760px]")}
        sideScroll={splitOpen ? undefined : "@max-[760px]:overflow-x-auto"}
        columns={splitOpen ? narrowColumns : wideColumns}
        data={rows}
        getRowId={(p) => String(p.id)}
        loading={list.isPending}
        refreshing={list.isFetching && !list.isPending}
        pageSize={s.pageSize}
        onOpenRow={open}
        isSelected={(r) => r.id === openId}
        savedList="provisions"
        stale={list.isError}
        closeGaps
        outdated={list.isPlaceholderData}
        focusRowsRef={focusRows}
        compactPager={splitOpen}
        footHint={
          <span className="flex items-center gap-1">
            <Kbd keys={["↑", "↓"]} /> 옮기기 · <Kbd keys={["Enter"]} /> 열기 · <Kbd keys={["/"]} /> 찾기
          </span>
        }
        countText={(r) => `${rangeText(data?.asked ?? range, today)} ${manager ? "" : "지원 고객 "}${countOf(r, "건")}`}
        footExtra={<PageSizeSelect state={s} />}
        server={{
          total: data?.total ?? 0,
          pageIndex: s.page - 1,
          onPageChange: (i) => s.setPage(i + 1),
          sorting: s.sorting,
          onSortingChange: s.onSortingChange,
        }}
      />
    );

  let panel: ReactNode = null;
  if (splitOpen) {
    if (opened)
      panel = (
        <ProvisionPanel
          key={opened.id}
          provision={opened}
          customer={one.data?.customer ?? null}
          waiting={one.data?.waiting ?? null}
          manager={manager}
          onClose={close}
          onSaved={(columns, swapped) => {
            if (columns) {
              markSaved("provisions", [opened.id], columns);
              if (swapped !== undefined) markSaved("provisions", [swapped], ["name", "birth"]);
            }
            close();
          }}
          onAskDelete={(a) => {
            landing.current = null;
            setAsk(a);
            setAsking(true);
          }}
          onGone={() => {
            focusNext.current = nextRow.current;
            close();
          }}
        />
      );
    else
      panel = (
        <SidePanel key={openId} title="제공 내역" onClose={close}>
          {one.isError ? (
            <ErrorBox title="제공 내역을 불러오지 못했어요" onRetry={() => void one.refetch()} retrying={one.isFetching}>
              {one.error instanceof ApiError && one.error.status >= 400 && one.error.status < 500 ? one.error.message : undefined}
            </ErrorBox>
          ) : (
            <PanelSkeleton />
          )}
        </SidePanel>
      );
  }

  const asked = ask?.provision;
  const askedAt = asked && formatDateTime(asked.providedAt);
  return (
    <>
      <SplitView panel={panel}>
        <ToolRow>
          <SearchField state={s} inputRef={searchRef} focusRowsRef={focusRows} autoFocus={openId === null} />
          {splitOpen ? <ActiveSearch state={s} fields={FIELDS} /> : <FieldSelect state={s} fields={FIELDS} />}
          <DateRangePicker value={range} onChange={changeRange} quicks={quicks} />
          {!splitOpen && (
            <ToolEnd>
              <Segmented label="기간 바로 고르기" hideLabel value={quick} options={quicks.map((q) => ({ value: q.id as string, label: q.label }))} onChange={(id) => changeRange(pickRange(quicks, id))} />
              <ExportButton pending={exporting} disabled={!data?.total} onClick={() => void doExport()} />
            </ToolEnd>
          )}
        </ToolRow>
        {!manager && (
          <Note className="shrink-0">지원 중인 고객의 내역만 보여요. 고치기·지우기는 책임자가 승인하면 반영돼요. 위 숫자는 모든 고객을 세요.</Note>
        )}
        {body}
      </SplitView>
      {asked && (
        <ConfirmDialog
          open={asking}
          onOpenChange={setAsking}
          destructive
          title={manager ? `${asked.customerName} 고객의 제공 내역을 지울까요?` : `${asked.customerName} 고객의 제공 내역 삭제를 요청할까요?`}
          description={
            <span className="keep-lines">
              {manager
                ? `${askedAt} 제공이에요. 지우면 되돌릴 수 없어요.\n그날 ${asked.customerName} 고객의 다른 제공이 없으면 방문 기록도 함께 지워져요.`
                : `${askedAt} 제공이에요. 책임자가 승인하면 지워져요.\n그날 다른 제공이 없으면 방문 기록도 함께 지워져요.${ask.dirty ? "\n고치던 고객·처리자는 함께 보내지 않고 버려요." : ""}`}
            </span>
          }
          confirmLabel={manager ? "제공 내역 지우기" : "삭제 요청"}
          restoreFocus={() => {
            if (openId !== null) return ask.back();
            // 창이 옅어지는 사이 벌써 다른 줄로 옮겼으면 빼앗지 않는다.
            if (document.activeElement && document.activeElement !== document.body) return;
            if (landing.current === null || !focusRows.current?.(landing.current)) searchRef.current?.focus();
          }}
          onConfirm={doDelete}
        />
      )}
    </>
  );
}

/** 바로 고르기 목록에서 고른 기간. */
export function pickRange(quicks: readonly { id: string; from: string; to: string }[], id: string): DateRange {
  const q = quicks.find((x) => x.id === id)!;
  return { from: q.from, to: q.to };
}

export function PanelSkeleton() {
  return (
    <div role="status" className="flex flex-col gap-3 pt-2">
      <span className="sr-only">불러오는 중…</span>
      {["w-1/2", "w-full", "w-5/6", "w-2/3"].map((w) => (
        <span key={w} className={cn("h-7 animate-pulse rounded-key bg-fillh", w)} />
      ))}
    </div>
  );
}
