import type { ColumnDef } from "@tanstack/react-table";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { deleteProvision, exportProvisions, goneMessage, refreshAfterProvisionChange, useProvisionList, type ProvisionRow, type ProvisionSort } from "../../api/stats";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { DataTable } from "../../components/DataTable";
import { toastError, toastInfo, toastSuccess } from "../../components/toast";
import { cn } from "../../lib/cn";
import { formatCount, formatDateTime, formatDay, todayKst } from "../../lib/format";
import { inputClass } from "../../components/Field";
import { EditProvisionDialog, REQUESTED } from "./EditProvisionDialog";
import { download, provisionSheet } from "./exports";
import { FilterRow, SearchBar, useClampPage, useListState } from "./ListControls";
import { QUICK_RANGES, quickRange } from "./periods";
import { ErrorBox } from "../../components/ErrorBox";


const FIELDS = [
  { id: "date", label: "제공일" },
  { id: "name", label: "고객명" },
  { id: "birth", label: "생년월일" },
  { id: "items", label: "가져간 품목" },
  { id: "handler", label: "처리자" },
];

const money = (n: number) => formatCount(Math.round(n * 10) / 10);

/** 품목 줄들을 칸마다 한 줄씩. 품목이 둘 이상이면 아래에 소계(예전 앱의 품목별 줄 + 소계 줄). */
function Lines({ row, pick, total, align = "left" }: { row: ProvisionRow; pick: (it: ProvisionRow["items"][number]) => string; total?: string; align?: "left" | "right" }) {
  return (
    <ul className={cn("space-y-0.5", align === "right" && "text-right")}>
      {row.items.map((it, i) => (
        <li key={i} className="truncate">
          {pick(it)}
        </li>
      ))}
      {row.items.length > 1 && (
        <li className="border-t border-line pt-0.5 font-semibold">{total ?? <span className="text-mut">소계</span>}</li>
      )}
    </ul>
  );
}

export function ProvisionsTab({ manager }: { manager: boolean }) {
  const qc = useQueryClient();
  const [range, setRange] = useState(() => quickRange("today"));
  const s = useListState<ProvisionSort>("date");
  const params = { ...range, ...s.search, sort: s.sort.id, dir: s.sort.dir, page: s.page, pageSize: s.pageSize };
  const rangeInvalid = range.from > range.to;
  const list = useProvisionList(params, !rangeInvalid);
  // 날짜 칸은 다 고친 뒤(칸을 떠나거나 Enter) 반영한다. 연도를 치는 동안 요청·검색 비우기가 일어나지 않게.
  const [dateDraft, setDateDraft] = useState(range);
  const searchRef = useRef<HTMLInputElement>(null);
  const data = list.data;
  useClampPage(data, s.page, s.setPage);
  const [editing, setEditing] = useState<ProvisionRow | null>(null);
  // 닫힌 뒤에도 창을 잠깐 남겨 두어야 초점을 돌려줄 수 있어서, 대상과 열림을 따로 둔다.
  const [deleting, setDeleting] = useState<ProvisionRow | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [exporting, setExporting] = useState(false);

  const changeRange = (r: { from: string; to: string }) => {
    setDateDraft(r);
    if (r.from === range.from && r.to === range.to) return;
    setRange(r);
    s.resetSearch();
  };
  const commitDates = () => {
    const r = { from: dateDraft.from || range.from, to: dateDraft.to || range.to };
    changeRange(r);
  };
  const today = todayKst();

  const columns = useMemo<ColumnDef<ProvisionRow>[]>(
    () => [
      {
        id: "date",
        accessorFn: (r) => r.providedAt,
        header: "제공일시",
        cell: ({ row }) => <span className="num whitespace-nowrap">{formatDateTime(row.original.providedAt)}</span>,
      },
      {
        id: "name",
        accessorFn: (r) => r.customerName,
        header: "고객명",
        cell: ({ row }) => (
          <span className="flex items-center gap-1.5 font-semibold">
            <span className="max-w-32 truncate">{row.original.customerName}</span>
            {row.original.lifelove && <span className="rounded-full bg-mint px-1.5 text-xs font-semibold text-forest">생명사랑</span>}
          </span>
        ),
      },
      { id: "birth", header: "생년월일", enableSorting: false, cell: ({ row }) => <span className="num whitespace-nowrap">{formatDay(row.original.customerBirth)}</span> },
      {
        id: "items",
        header: "가져간 품목",
        enableSorting: false,
        meta: { className: "max-w-56" },
        cell: ({ row }) => <Lines row={row.original} pick={(it) => it.name} />,
      },
      {
        id: "qty",
        header: "수량",
        enableSorting: false,
        meta: { align: "right" },
        cell: ({ row }) => (
          <span className="num">
            <Lines row={row.original} align="right" pick={(it) => formatCount(it.quantity)} total={formatCount(row.original.items.reduce((a, it) => a + it.quantity, 0))} />
          </span>
        ),
      },
      {
        id: "price",
        header: "단가",
        enableSorting: false,
        meta: { align: "right" },
        cell: ({ row }) => (
          <span className="num">
            <Lines row={row.original} align="right" pick={(it) => money(it.price)} total=" " />
          </span>
        ),
      },
      {
        id: "total",
        header: "총가격",
        enableSorting: false,
        meta: { align: "right" },
        cell: ({ row }) =>
          row.original.items.length > 1 ? (
            <span className="num">
              <Lines row={row.original} align="right" pick={(it) => money(it.price * it.quantity)} total={money(row.original.total)} />
            </span>
          ) : (
            <span className="num">{money(row.original.total)}</span>
          ),
      },
      { id: "handler", accessorFn: (r) => r.handledBy, header: "처리자", cell: ({ row }) => <span className="block max-w-40 truncate">{row.original.handledBy ?? "-"}</span> },
      {
        id: "note",
        header: "비고",
        enableSorting: false,
        meta: { className: "min-w-32 max-w-56" },
        // 두 줄까지 보이고 넘치면 줄인다. 전체는 고치기 창(제공 내역 판)에서 본다.
        cell: ({ row }) =>
          row.original.note ? (
            <span className="line-clamp-2 break-words" title={row.original.note}>
              {row.original.note}
            </span>
          ) : (
            <span className="text-mut">-</span>
          ),
      },
      {
        id: "actions",
        header: "관리",
        enableSorting: false,
        meta: { align: "center" },
        cell: ({ row }) => (
          <div className="flex justify-center gap-1">
            <Button size="sm" variant="quiet" onClick={() => setEditing(row.original)} aria-label={`${row.original.customerName} ${formatDateTime(row.original.providedAt)} 제공 내역 고치기`}>
              고치기
            </Button>
            <Button
              size="sm"
              variant="quiet"
              className="text-red hover:text-red2"
              onClick={() => {
                setDeleting(row.original);
                setDeleteOpen(true);
              }}
              aria-label={`${row.original.customerName} ${formatDateTime(row.original.providedAt)} 제공 내역 지우기`}
            >
              지우기
            </Button>
          </div>
        ),
      },
    ],
    [],
  );

  async function doExport() {
    if (exporting || rangeInvalid) return;
    setExporting(true);
    try {
      const search = s.flush();
      const rows = await exportProvisions({ ...range, ...search, sort: s.sort.id, dir: s.sort.dir });
      if (!rows.length) toastInfo("내려받을 제공 내역이 없어요.");
      else await download(provisionSheet(rows));
    } catch (err) {
      toastError(err, "내려받지 못했어요. 잠시 뒤 다시 시도하세요.");
    } finally {
      setExporting(false);
    }
  }

  const filtered = s.search.q !== "" || (s.search.field !== "" && s.search.fq !== "");
  return (
    <>
      <FilterRow
        actions={
          <Button pending={exporting} disabled={rangeInvalid} onClick={() => void doExport()}>
            엑셀 내려받기
          </Button>
        }
      >
        <div>
          <label htmlFor="prov-from" className="mb-1.5 block text-sm font-semibold">
            시작일
          </label>
          <input
            id="prov-from"
            type="date"
            max={today}
            value={dateDraft.from}
            onChange={(e) => setDateDraft({ ...dateDraft, from: e.target.value })}
            onBlur={commitDates}
            onKeyDown={(e) => e.key === "Enter" && commitDates()}
            className={inputClass(rangeInvalid, "num w-40")}
          />
        </div>
        <div>
          <label htmlFor="prov-to" className="mb-1.5 block text-sm font-semibold">
            끝일
          </label>
          <input
            id="prov-to"
            type="date"
            max={today}
            value={dateDraft.to}
            onChange={(e) => setDateDraft({ ...dateDraft, to: e.target.value })}
            onBlur={commitDates}
            onKeyDown={(e) => e.key === "Enter" && commitDates()}
            className={inputClass(rangeInvalid, "num w-40")}
          />
        </div>
        <div role="group" aria-label="기간 바로 고르기" className="flex flex-wrap gap-1">
          {QUICK_RANGES.map((r) => {
            const v = quickRange(r.id, today);
            const on = v.from === range.from && v.to === range.to;
            return (
              <button
                key={r.id}
                type="button"
                aria-pressed={on}
                onClick={() => changeRange(v)}
                className={cn(
                  "h-10 rounded-ctl px-3 text-[15px] font-semibold transition-[background-color,color] duration-150 ease-out",
                  on ? "bg-forest text-on" : "text-mut hover:bg-chip hover:text-ink",
                )}
              >
                {r.label}
              </button>
            );
          })}
        </div>
      </FilterRow>
      {rangeInvalid && (
        <p role="alert" className="mb-3 text-sm font-medium text-red">
          시작일이 끝일보다 늦어요. 기간을 다시 고르세요.
        </p>
      )}

      <SearchBar state={s} fields={FIELDS} placeholder="고객명, 생년월일, 품목, 처리자…" inputRef={searchRef} />

      {list.isError && !rangeInvalid ? (
        <ErrorBox title="제공 내역을 불러오지 못했어요" onRetry={() => void list.refetch()} retrying={list.isFetching} />
      ) : (
        <DataTable
          label="물품 제공 내역"
          columns={columns}
          data={rangeInvalid ? [] : data?.provisions}
          getRowId={(p) => String(p.id)}
          loading={list.isPending && !rangeInvalid}
          refreshing={list.isFetching && !list.isPending}
          pageSize={s.pageSize}
          empty={
            <span>
              조건에 맞는 제공 내역이 없어요.
              <span className="mt-1 block text-sm text-mut">{filtered ? "검색어를 바꾸거나 기간을 다시 골라 보세요." : "기간을 다시 골라 보세요."}</span>
            </span>
          }
          server={{
            total: rangeInvalid ? 0 : (data?.total ?? 0),
            pageIndex: s.page - 1,
            onPageChange: (i) => s.setPage(i + 1),
            sorting: s.sorting,
            onSortingChange: s.onSortingChange,
          }}
        />
      )}

      <EditProvisionDialog target={editing} manager={manager} onClose={() => setEditing(null)} />
      {deleting && (
        <ConfirmDialog
          open={deleteOpen}
          onOpenChange={setDeleteOpen}
          title={manager ? "이 제공 내역을 지울까요?" : "제공 내역 삭제를 요청할까요?"}
          description={
            <>
              {deleting.customerName}, {formatDateTime(deleting.providedAt)} 제공 내역이에요.{" "}
              {manager ? "지우면 되돌릴 수 없어요. 그날 이 고객의 다른 제공이 없으면 방문 기록도 함께 지워져요." : "책임자가 승인하면 지워져요."}
            </>
          }
          confirmLabel={manager ? "제공 내역 지우기" : "삭제 요청"}
          destructive
          restoreFocus={manager ? () => searchRef.current?.focus() : undefined}
          onConfirm={async () => {
            try {
              const r = await deleteProvision(deleting.id, deleting.version);
              toastSuccess(r.kind === "requested" ? REQUESTED : "제공 내역을 지웠어요.");
            } catch (err) {
              const gone = goneMessage(err);
              if (!gone) throw err;
              toastError(undefined, gone);
            }
            await refreshAfterProvisionChange(qc);
          }}
        />
      )}
    </>
  );
}
