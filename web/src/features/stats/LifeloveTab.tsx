import type { ColumnDef } from "@tanstack/react-table";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { cancelLifelove, exportLife, goneMessage, refreshAfterProvisionChange, useLifeList, type LifeRow, type LifeSort } from "../../api/stats";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { DataTable } from "../../components/DataTable";
import { toastError, toastInfo, toastSuccess } from "../../components/toast";
import { formatDateTime, formatDay } from "../../lib/format";
import { download, lifeSheet } from "./exports";
import { FilterRow, SearchBar, selectClass, useClampPage, useListState } from "./ListControls";
import { currentQuarter } from "./periods";
import { REQUESTED } from "./EditProvisionDialog";

/** 생명사랑 제공 현황(분기별). 이용자구분·분류는 관리직만 본다. */
export function LifeloveTab({ manager }: { manager: boolean }) {
  const qc = useQueryClient();
  const now = useMemo(() => currentQuarter(), []);
  const [year, setYear] = useState(now.year);
  const [q, setQ] = useState(now.q);
  const quarter = `${year}-Q${q}`;
  const s = useListState<LifeSort>("date");
  const list = useLifeList({ quarter, ...s.search, sort: s.sort.id, dir: s.sort.dir, page: s.page, pageSize: s.pageSize });
  const data = list.data;
  useClampPage(data, s.page, s.setPage);
  const [exporting, setExporting] = useState(false);
  // 닫힌 뒤에도 창을 잠깐 남겨 두어야 초점을 돌려줄 수 있어서, 대상과 열림을 따로 둔다.
  const [cancelling, setCancelling] = useState<LifeRow | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const fields = useMemo(
    () => [
      { id: "name", label: "성명" },
      { id: "birth", label: "생년월일" },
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
    const cols: ColumnDef<LifeRow>[] = [
      {
        id: "name",
        accessorFn: (r) => r.name,
        header: "성명",
        cell: ({ row }) => (
          <span className="block">
            <span className="block max-w-36 truncate font-semibold">{row.original.name}</span>
            <span className="num block text-sm text-ink-faint">{formatDateTime(row.original.providedAt)}</span>
          </span>
        ),
      },
      { id: "birth", accessorFn: (r) => r.birth, header: "생년월일", cell: ({ row }) => <span className="num whitespace-nowrap">{formatDay(row.original.birth)}</span> },
      { id: "gender", header: "성별", enableSorting: false, cell: ({ row }) => row.original.gender ?? "-" },
    ];
    if (manager)
      cols.push(
        { id: "userType", header: "이용자구분", enableSorting: false, cell: ({ row }) => <span className="block max-w-36 truncate">{row.original.userType || "-"}</span> },
        { id: "category", header: "이용자분류", enableSorting: false, cell: ({ row }) => <span className="block max-w-36 truncate">{row.original.category || "-"}</span> },
      );
    cols.push({
      id: "actions",
      header: "관리",
      enableSorting: false,
      meta: { align: "center" },
      cell: ({ row }) => (
        <Button size="sm" variant="ghost" className="text-danger hover:text-danger-strong" onClick={() => {
            setCancelling(row.original);
            setCancelOpen(true);
          }}
          aria-label={`${row.original.name} ${formatDateTime(row.original.providedAt)} 생명사랑 내역 지우기`}
        >
          지우기
        </Button>
      ),
    });
    return cols;
  }, [manager]);

  async function doExport() {
    if (exporting) return;
    setExporting(true);
    try {
      const rows = await exportLife({ quarter, ...s.flush(), sort: s.sort.id, dir: s.sort.dir });
      if (!rows.length) toastInfo("내려받을 생명사랑 내역이 없어요.");
      else await download(lifeSheet(rows, manager));
    } catch (err) {
      toastError(err, "내려받지 못했어요. 잠시 뒤 다시 시도하세요.");
    } finally {
      setExporting(false);
    }
  }

  const years = Array.from({ length: 6 }, (_, i) => now.year - i);
  const filtered = s.search.q !== "" || (s.search.field !== "" && s.search.fq !== "");
  return (
    <>
      <FilterRow
        actions={
          <Button pending={exporting} onClick={() => void doExport()}>
            엑셀 내려받기
          </Button>
        }
      >
        <div>
          <label htmlFor="life-year" className="mb-1.5 block text-sm font-semibold">
            연도
          </label>
          <select
            id="life-year"
            value={year}
            onChange={(e) => {
              setYear(Number(e.target.value));
              s.resetSearch();
            }}
            className={selectClass}
          >
            {years.map((y) => (
              <option key={y} value={y}>
                {y}년
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="life-q" className="mb-1.5 block text-sm font-semibold">
            분기
          </label>
          <select
            id="life-q"
            value={q}
            onChange={(e) => {
              setQ(Number(e.target.value));
              s.resetSearch();
            }}
            className={selectClass}
          >
            {[1, 2, 3, 4].map((n) => (
              <option key={n} value={n}>
                {n}분기
              </option>
            ))}
          </select>
        </div>
      </FilterRow>

      <SearchBar state={s} fields={fields} placeholder={manager ? "성명, 생년월일, 성별, 이용자구분·분류…" : "성명, 생년월일, 성별…"} inputRef={searchRef} />

      {list.isError ? (
        <div role="alert" className="rounded-panel border border-line bg-paper px-6 py-10 text-center">
          <p className="font-semibold">생명사랑 내역을 불러오지 못했어요.</p>
          <Button className="mt-4" onClick={() => void list.refetch()}>
            다시 불러오기
          </Button>
        </div>
      ) : (
        <DataTable
          label="생명사랑 제공 현황"
          columns={columns}
          data={data?.lifelove}
          getRowId={(r) => String(r.id)}
          loading={list.isPending}
          refreshing={list.isFetching && !list.isPending}
          pageSize={s.pageSize}
          empty={
            <span>
              생명사랑 제공 내역이 없어요.
              <span className="mt-1 block text-sm text-ink-faint">{filtered ? "검색어를 바꾸거나 분기를 다시 골라 보세요." : "분기를 다시 골라 보세요."}</span>
            </span>
          }
          server={{ total: data?.total ?? 0, pageIndex: s.page - 1, onPageChange: (i) => s.setPage(i + 1), sorting: s.sorting, onSortingChange: s.onSortingChange }}
        />
      )}

      {cancelling && (
        <ConfirmDialog
          open={cancelOpen}
          onOpenChange={setCancelOpen}
          title={manager ? "생명사랑 내역을 지울까요?" : "생명사랑 내역 삭제를 요청할까요?"}
          description={
            <>
              {cancelling.name}, {formatDateTime(cancelling.providedAt)} 제공이에요.{" "}
              {manager ? "생명사랑 표시만 떼고 제공 내역은 그대로 남아요." : "관리직이 승인하면 생명사랑 표시가 떼어지고, 제공 내역은 그대로 남아요."}
            </>
          }
          confirmLabel={manager ? "생명사랑 내역 지우기" : "삭제 요청"}
          destructive
          restoreFocus={manager ? () => searchRef.current?.focus() : undefined}
          onConfirm={async () => {
            try {
              const r = await cancelLifelove(cancelling.id, cancelling.version);
              toastSuccess(r.kind === "requested" ? REQUESTED : "생명사랑 내역을 지웠어요.");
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
