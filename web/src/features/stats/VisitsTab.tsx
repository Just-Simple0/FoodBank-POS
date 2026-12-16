import type { ColumnDef } from "@tanstack/react-table";
import { useMemo, useState } from "react";
import { exportVisits, useVisitList, type VisitRow, type VisitSort } from "../../api/stats";
import { Button } from "../../components/Button";
import { DataTable } from "../../components/DataTable";
import { toastError, toastSuccess } from "../../components/toast";
import { formatDay } from "../../lib/format";
import { download, visitSheet } from "./exports";
import { FilterRow, SearchBar, selectClass, useClampPage, useListState } from "./ListControls";
import { dotted, fiscalLabel, fiscalYears } from "./periods";

const FIELDS = [
  { id: "name", label: "고객명" },
  { id: "birth", label: "생년월일" },
  { id: "dates", label: "방문일자 목록" },
];

/** 이용자별 방문 일자(회계연도, 3월 시작). */
export function VisitsTab() {
  const years = useMemo(() => fiscalYears(), []);
  const [fy, setFy] = useState(years[0]!);
  const s = useListState<VisitSort>("name");
  const list = useVisitList({ fy, ...s.search, sort: s.sort.id, dir: s.sort.dir, page: s.page, pageSize: s.pageSize });
  const data = list.data;
  useClampPage(data, s.page, s.setPage);
  const [exporting, setExporting] = useState(false);

  const columns = useMemo<ColumnDef<VisitRow>[]>(
    () => [
      { id: "name", accessorFn: (r) => r.name, header: "고객명", cell: ({ row }) => <span className="block max-w-36 truncate font-semibold">{row.original.name ?? "-"}</span> },
      { id: "birth", accessorFn: (r) => r.birth, header: "생년월일", cell: ({ row }) => <span className="num whitespace-nowrap">{formatDay(row.original.birth)}</span> },
      {
        id: "dates",
        accessorFn: (r) => r.dates[0],
        header: "방문일자 목록",
        sortDescFirst: true,
        cell: ({ row }) => (
          <ul className="flex flex-wrap gap-1.5" aria-label={`방문 ${row.original.dates.length}번`}>
            {row.original.dates.map((d) => (
              <li key={d} className="num rounded-full bg-husk px-2 py-0.5 text-[13px] font-semibold text-ink-soft">
                {dotted(d)}
              </li>
            ))}
          </ul>
        ),
      },
    ],
    [],
  );

  async function doExport() {
    if (exporting) return;
    setExporting(true);
    try {
      const rows = await exportVisits({ fy, ...s.flush(), sort: s.sort.id, dir: s.sort.dir });
      if (!rows.length) toastSuccess("내려받을 방문 기록이 없어요.");
      else await download(visitSheet(rows));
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
          <Button pending={exporting} onClick={() => void doExport()}>
            엑셀 내려받기
          </Button>
        }
      >
        <div>
          <label htmlFor="visit-fy" className="mb-1.5 block text-sm font-semibold">
            회계연도
          </label>
          <select
            id="visit-fy"
            value={fy}
            onChange={(e) => {
              setFy(e.target.value);
              s.resetSearch();
            }}
            className={selectClass}
          >
            {years.map((y) => (
              <option key={y} value={y}>
                {y} ({fiscalLabel(y)})
              </option>
            ))}
          </select>
        </div>
      </FilterRow>

      <SearchBar state={s} fields={FIELDS} placeholder="고객명, 생년월일, 방문일…" />

      {list.isError ? (
        <div role="alert" className="rounded-panel border border-line bg-paper px-6 py-10 text-center">
          <p className="font-semibold">방문 기록을 불러오지 못했어요.</p>
          <Button className="mt-4" onClick={() => void list.refetch()}>
            다시 불러오기
          </Button>
        </div>
      ) : (
        <DataTable
          label="이용자별 방문 일자"
          columns={columns}
          data={data?.visits}
          getRowId={(v) => v.key}
          loading={list.isPending}
          refreshing={list.isFetching && !list.isPending}
          pageSize={s.pageSize}
          empty={
            <span>
              조건에 맞는 방문 기록이 없어요.
              <span className="mt-1 block text-sm text-ink-faint">{filtered ? "검색어를 바꾸거나 회계연도를 다시 골라 보세요." : "회계연도를 다시 골라 보세요."}</span>
            </span>
          }
          server={{ total: data?.total ?? 0, pageIndex: s.page - 1, onPageChange: (i) => s.setPage(i + 1), sorting: s.sorting, onSortingChange: s.onSortingChange }}
        />
      )}
    </>
  );
}
