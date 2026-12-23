import type { ColumnDef } from "@tanstack/react-table";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { alreadyRequested, cancelLifelove, exportLife, goneMessage, refreshAfterProvisionChange, useLifeList, type LifeRow, type LifeSort } from "../../api/stats";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { DataTable } from "../../components/DataTable";
import { EmptyState } from "../../components/EmptyState";
import { ErrorBox } from "../../components/ErrorBox";
import { selectClass } from "../../components/Field";
import { Kbd } from "../../components/Kbd";
import { Note } from "../../components/Note";
import { Segmented } from "../../components/Segmented";
import { toastError, toastInfo, toastSuccess } from "../../components/toast";
import { cn } from "../../lib/cn";
import { formatDateTime, formatDay } from "../../lib/format";
import { josa } from "../../lib/josa";
import { useSlashFocus } from "../../lib/useSlashFocus";
import { download, lifeSheet } from "./exports";
import { countOf, ExportButton, FieldSelect, PageSizeSelect, SearchField, StateCard, ToolEnd, ToolRow, useClampPage, useListState } from "./ListControls";
import { DELETE_FAILED, EXPORT_FAILED, REQUESTED, withFallback } from "./messages";
import { currentQuarter, quarterText } from "./periods";

const QUARTERS = [1, 2, 3, 4].map((n) => ({ value: String(n), label: `${n}분기` }));

/** 생명사랑 제공 현황(REC-08, 09). 이용자구분·분류는 책임자만 본다. */
export function LifeloveTab({ manager }: { manager: boolean }) {
  const qc = useQueryClient();
  const now = useMemo(() => currentQuarter(), []);
  const [year, setYear] = useState(now.year);
  const [q, setQ] = useState(now.q);
  const quarter = `${year}-Q${q}`;
  const s = useListState<LifeSort>("name");
  const list = useLifeList({ quarter, ...s.search, sort: s.sort.id, dir: s.sort.dir, page: s.page, pageSize: s.pageSize });
  const data = list.data;
  useClampPage(data, s.page, s.setPage);
  const [exporting, setExporting] = useState(false);
  // 닫힌 뒤에도 창을 잠깐 남겨 두어야 초점을 돌려줄 수 있어서, 대상과 열림을 따로 둔다.
  const [target, setTarget] = useState<LifeRow | null>(null);
  const [asking, setAsking] = useState(false);
  /** 이 제공에 다른 승인 요청이 이미 기다린다는 서버의 안내(담당자). */
  const [waiting, setWaiting] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const focusRows = useRef<((id?: string) => boolean | void) | null>(null);
  /** 창이 닫힌 뒤 초점을 둘 줄. */
  const focusNext = useRef<string | null>(null);
  useSlashFocus(searchRef);

  const ask = (r: LifeRow) => {
    focusNext.current = String(r.id);
    setTarget(r);
    setWaiting(null);
    setAsking(true);
  };

  const fields = useMemo(
    () => [
      { id: "name", label: "성명" },
      { id: "birth", label: "생년월일" },
      { id: "date", label: "제공일" },
      { id: "gender", label: "성별" },
      ...(manager
        ? [
            { id: "userType", label: "이용자구분" },
            { id: "category", label: "이용자분류" },
          ]
        : []),
    ],
    [manager],
  );

  const columns = useMemo<ColumnDef<LifeRow>[]>(() => {
    // 책임자는 열이 일곱이라, 좁은 창에서는 폭과 옆 여백을 줄여 가로로 넘기지 않아도 단추까지 보이게 한다.
    const cell = (wide?: string | false, narrow?: string) => cn(wide, manager && ["max-[1339px]:px-2.5!", narrow]);
    return [
      { id: "name", accessorFn: (r) => r.name, header: "성명", meta: { className: cell("w-[120px] min-[1800px]:w-[180px]", "max-[1339px]:w-[92px]") }, cell: ({ row }) => <b className="block truncate font-bold">{row.original.name}</b> },
      { id: "birth", accessorFn: (r) => r.birth, header: "생년월일", meta: { className: cell("w-[124px] min-[1800px]:w-[160px]", "max-[1339px]:w-[108px]") }, cell: ({ row }) => <span className="num whitespace-nowrap text-mut">{formatDay(row.original.birth)}</span> },
      // 한 분기에 두 번 받은 고객의 두 줄을 가린다.
      { id: "date", accessorFn: (r) => r.providedAt, header: "제공일시", meta: { className: cell("w-[164px] min-[1800px]:w-[200px]", "max-[1339px]:w-[148px]") }, cell: ({ row }) => <span className="num whitespace-nowrap">{formatDateTime(row.original.providedAt)}</span> },
      { id: "gender", header: "성별", enableSorting: false, meta: { className: cell(manager && "w-[64px] min-[1800px]:w-[100px]", "max-[1339px]:w-[52px]") }, cell: ({ row }) => row.original.gender ?? "-" },
      ...(manager
        ? ([
            { id: "userType", header: "이용자구분", enableSorting: false, meta: { className: cell("w-[194px] min-[1800px]:w-[240px]", "max-[1339px]:w-[160px] max-[1099px]:w-[118px]") }, cell: ({ row }) => <span className="block truncate" title={row.original.userType || undefined}>{row.original.userType || "-"}</span> },
            { id: "category", header: "이용자분류", enableSorting: false, meta: { className: cell() }, cell: ({ row }) => <span className="block truncate" title={row.original.category || undefined}>{row.original.category || "-"}</span> },
          ] satisfies ColumnDef<LifeRow>[])
        : []),
      {
        id: "actions",
        header: () => <span className="sr-only">지우기</span>,
        enableSorting: false,
        meta: { align: "right", className: cell("w-[230px]", "max-[1339px]:w-[190px]") },
        // 단추는 키보드로 고른 줄과 마우스가 올라간 줄에만 보인다. Delete 꼬리표는 그 키가 지울 줄(초점이 있는 줄)에만 붙어, 둘이 함께 보여도 어느 줄인지 안다.
        cell: ({ row }) => (
          <span className="row-buttons inline-flex items-center gap-2">
            <Button size="sm" variant="danger-soft" onClick={() => ask(row.original)} aria-label={`${row.original.name} ${formatDateTime(row.original.providedAt)} ${manager ? "생명사랑 지우기" : "삭제 요청"}`}>
              {manager ? "생명사랑 지우기" : "삭제 요청"}
            </Button>
            <Kbd keys={["Delete"]} className="invisible group-focus-visible/row:visible group-focus/row:group-hover/row:visible" />
          </span>
        ),
      },
    ];
  }, [manager]);

  async function doExport() {
    if (exporting) return;
    setExporting(true);
    try {
      const all = await exportLife({ quarter, ...s.flush(), sort: s.sort.id, dir: s.sort.dir });
      if (!all.length) toastInfo("내려받을 생명사랑 내역이 없어요.");
      else {
        const sheet = lifeSheet(all, manager);
        await download(sheet);
        toastSuccess(`${sheet.filename}를 내려받았어요.`);
      }
    } catch (err) {
      toastError(withFallback(err, EXPORT_FAILED));
    } finally {
      setExporting(false);
    }
  }

  const years = Array.from({ length: 6 }, (_, i) => now.year - i);
  let body: ReactNode;
  if (list.isError)
    body = (
      <StateCard>
        <ErrorBox title="생명사랑 제공 현황을 불러오지 못했어요" onRetry={() => void list.refetch()} retrying={list.isFetching} />
      </StateCard>
    );
  else if (data && data.total === 0)
    body = (
      <StateCard busy={list.isFetching}>
        {data.asked.q ? (
          <EmptyState
            title={`${josa(`‘${data.asked.q}’`, "(으)로")} 찾은 생명사랑 제공 내역이 없어요`}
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
            검색어를 바꾸거나 연도·분기를 다시 골라 보세요.
          </EmptyState>
        ) : (
          <EmptyState title={`${quarterText(data.asked.quarter)}에는 생명사랑 제공 내역이 없어요`}>연도나 분기를 다시 골라 보세요.</EmptyState>
        )}
      </StateCard>
    );
  else
    body = (
      <DataTable
        fill
        label="생명사랑 제공 현황"
        closeGaps
        outdated={list.isPlaceholderData}
        // 반 화면(960px)까지는 다 들어온다. 더 좁으면 옆으로 넘긴다.
        tableClass={cn("table-fixed", manager ? "min-w-[1020px] max-[1339px]:min-w-[780px]" : "min-w-[760px]")}
        sideScroll={manager ? "@max-[780px]:overflow-x-auto min-[1340px]:@max-[1020px]:overflow-x-auto" : "@max-[760px]:overflow-x-auto"}
        columns={columns}
        data={data?.lifelove}
        getRowId={(r) => String(r.id)}
        loading={list.isPending}
        refreshing={list.isFetching && !list.isPending}
        pageSize={s.pageSize}
        rowNav
        onRowKey={(e, row) => {
          if (e.key !== "Delete" || e.repeat) return;
          e.preventDefault();
          ask(row);
        }}
        focusRowsRef={focusRows}
        footHint={
          <span className="flex items-center gap-1">
            <Kbd keys={["↑", "↓"]} /> 옮기기 · <Kbd keys={["Delete"]} /> {manager ? "지우기" : "삭제 요청"} · <Kbd keys={["/"]} /> 찾기
          </span>
        }
        countText={(r) => `${quarterText(data?.asked.quarter ?? quarter)} ${countOf(r, "건")}`}
        footExtra={<PageSizeSelect state={s} />}
        server={{ total: data?.total ?? 0, pageIndex: s.page - 1, onPageChange: (i) => s.setPage(i + 1), sorting: s.sorting, onSortingChange: s.onSortingChange }}
      />
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3.5">
      <ToolRow>
        <SearchField state={s} inputRef={searchRef} focusRowsRef={focusRows} autoFocus />
        <FieldSelect state={s} fields={fields} />
        <ToolEnd>
          <span className="flex flex-wrap items-center gap-2">
            <label htmlFor="life-year" className="text-[13.5px] font-bold whitespace-nowrap text-mut">
              연도
            </label>
            <select
              id="life-year"
              value={year}
              onChange={(e) => {
                setYear(Number(e.target.value));
                s.resetSearch();
              }}
              className={selectClass("w-[120px]")}
            >
              {years.map((y) => (
                <option key={y} value={y}>
                  {y}년
                </option>
              ))}
            </select>
            <Segmented
              label="분기"
              hideLabel
              value={String(q)}
              options={QUARTERS}
              onChange={(v) => {
                setQ(Number(v));
                s.resetSearch();
              }}
              className="ml-1"
            />
          </span>
          <ExportButton pending={exporting} disabled={!data?.total} onClick={() => void doExport()} />
        </ToolEnd>
      </ToolRow>
      {!manager && <Note className="shrink-0">지원 중인 고객만 보여요. 생명사랑 지우기는 책임자가 승인하면 반영돼요.</Note>}
      {body}

      {target && (
        <ConfirmDialog
          open={asking}
          onOpenChange={setAsking}
          destructive
          title={manager ? `${target.name} 고객의 생명사랑 표시를 지울까요?` : `${target.name} 고객의 생명사랑 표시 삭제를 요청할까요?`}
          description={
            <span className="keep-lines">
              {`${formatDateTime(target.providedAt)} 제공이에요.\n${manager ? "생명사랑 표시만 떼고 제공 내역은 그대로 남아요." : "책임자가 승인하면 표시가 떼어져요. 제공 내역은 그대로 남아요."}`}
            </span>
          }
          confirmLabel={manager ? "생명사랑 지우기" : "삭제 요청"}
          cancelLabel={waiting ? "닫기" : "취소"}
          confirmDisabled={waiting !== null}
          restoreFocus={() => {
            if (!focusNext.current || !focusRows.current?.(focusNext.current)) searchRef.current?.focus();
          }}
          onConfirm={async () => {
            const rows = data?.lifelove ?? [];
            const i = rows.findIndex((r) => r.id === target.id);
            const next = rows[i + 1] ?? rows[i - 1];
            let removed = true;
            try {
              const r = await cancelLifelove(target.id, target.version);
              // 잇달아 지워도 같은 알림이 쌓이지 않고 그 자리에서 바뀐다.
              toastSuccess(r.kind === "requested" ? REQUESTED : "생명사랑 표시를 지웠어요.", "lifelove-delete");
              removed = r.kind === "done";
            } catch (err) {
              const already = alreadyRequested(err);
              if (already) {
                setWaiting(already);
                return false;
              }
              const gone = goneMessage(err);
              if (!gone) throw withFallback(err, DELETE_FAILED);
              toastError(undefined, gone);
            }
            if (removed) focusNext.current = next ? String(next.id) : null;
            await refreshAfterProvisionChange(qc);
          }}
        >
          {waiting && (
            <Note tone="yellow" role="alert">
              {waiting}
            </Note>
          )}
        </ConfirmDialog>
      )}
    </div>
  );
}
