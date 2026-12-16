import type { ColumnDef, SortingState } from "@tanstack/react-table";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { exportCustomers, STATUSES, useCustomerList, type CustomerStatus, type CustomerView, type ListParams, type SortKey } from "../../api/customers";
import { useActiveMe } from "../../app/Gate";
import { Button } from "../../components/Button";
import { DataTable } from "../../components/DataTable";
import { PageHeader } from "../../components/PageHeader";
import { Tag } from "../../components/Tag";
import { toastError } from "../../components/toast";
import { cn } from "../../lib/cn";
import { formatDay, formatPhone, todayKst } from "../../lib/format";
import { inputClass } from "../provision/Field";
import { CustomerEditor, type EditorTarget } from "./CustomerEditor";
import { ImportDialog } from "./ImportDialog";

const SORTS: SortKey[] = ["name", "birth", "region1", "lastVisit"];
const STATUS_TONE: Record<CustomerStatus, "leaf" | "neutral" | "grain" | "danger"> = { 지원: "leaf", 중단: "grain", 제외: "neutral", 사망: "neutral" };

/** 주소의 검색 조건을 읽는다. 잘못된 값은 기본값으로. */
function readParams(sp: URLSearchParams, manager: boolean): ListParams {
  const sort = sp.get("sort") as SortKey | null;
  const status = sp.get("status") as CustomerStatus | null;
  const page = Number(sp.get("page"));
  return {
    q: sp.get("q") ?? "",
    status: manager && status && (STATUSES as readonly string[]).includes(status) ? status : "",
    sort: sort && SORTS.includes(sort) ? sort : "name",
    dir: sp.get("dir") === "desc" ? "desc" : "asc",
    page: Number.isInteger(page) && page > 1 ? page : 1,
  };
}

export function CustomersPage() {
  const me = useActiveMe();
  const manager = me.user.role === "manager";
  const [sp, setSp] = useSearchParams();
  const params = readParams(sp, manager);
  const list = useCustomerList(params);
  const [editor, setEditor] = useState<EditorTarget | null>(null);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);

  const update = (patch: Partial<ListParams>) => {
    const next = { ...params, page: 1, ...patch };
    const s = new URLSearchParams();
    if (next.q) s.set("q", next.q);
    if (next.status) s.set("status", next.status);
    if (next.sort !== "name") s.set("sort", next.sort);
    if (next.dir !== "asc") s.set("dir", next.dir);
    if (next.page > 1) s.set("page", String(next.page));
    setSp(s, { replace: true });
  };
  // 검색어 타이머가 그사이 바뀐 상태·정렬을 되돌리지 않도록, 늘 마지막 화면의 update를 부른다.
  const latestUpdate = useRef(update);
  useEffect(() => {
    latestUpdate.current = update;
  });

  // 검색어는 잠깐 멈췄을 때 주소에 반영한다.
  const [q, setQ] = useState(params.q);
  const lastUrlQ = useRef(params.q);
  useEffect(() => {
    // 뒤로 가기 등으로 주소가 바뀌면 입력칸도 맞춘다.
    if (params.q !== lastUrlQ.current) {
      lastUrlQ.current = params.q;
      setQ(params.q);
    }
  }, [params.q]);
  useEffect(() => {
    if (q.trim() === params.q) return;
    const t = setTimeout(() => {
      lastUrlQ.current = q.trim();
      latestUpdate.current({ q: q.trim() });
    }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  // 보던 쪽이 없어지면(지운 뒤 등) 마지막 쪽으로.
  const data = list.data;
  useEffect(() => {
    if (!data) return;
    const last = Math.max(1, Math.ceil(data.total / data.pageSize));
    if (params.page > last) update({ page: last });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, params.page]);

  const columns = useMemo<ColumnDef<CustomerView>[]>(() => {
    const cols: ColumnDef<CustomerView>[] = [
      {
        id: "name",
        accessorKey: "name",
        header: "이름",
        cell: ({ row }) => (
          <button
            type="button"
            onClick={() => setEditor({ kind: "edit", id: row.original.id })}
            className="max-w-48 truncate text-left font-semibold text-ink underline-offset-4 hover:text-leaf hover:underline"
          >
            {row.original.name}
          </button>
        ),
      },
      {
        id: "birth",
        accessorKey: "birth",
        header: "생년월일",
        cell: ({ row }) => (
          <span className="num whitespace-nowrap">
            {formatDay(row.original.birth)}
            {row.original.gender && <span className="ml-1.5 text-ink-soft">{row.original.gender}</span>}
          </span>
        ),
      },
    ];
    if (manager)
      cols.push({
        id: "status",
        header: "상태",
        enableSorting: false,
        cell: ({ row }) => (row.original.status ? <Tag tone={STATUS_TONE[row.original.status]}>{row.original.status}</Tag> : null),
      });
    cols.push(
      { id: "region1", accessorKey: "region1", header: "행정구역", cell: ({ row }) => <span className="block max-w-32 truncate">{row.original.region1 || "-"}</span> },
      {
        id: "phone",
        header: "전화번호",
        enableSorting: false,
        cell: ({ row }) => <span className="num whitespace-nowrap">{formatPhone(row.original.phonePrimary)}</span>,
      },
    );
    if (manager)
      cols.push({
        id: "type",
        header: "이용자구분",
        enableSorting: false,
        cell: ({ row }) => <span className="block max-w-36 truncate">{row.original.userType || "-"}</span>,
      });
    cols.push(
      {
        id: "note",
        header: "비고",
        enableSorting: false,
        meta: { className: "max-md:hidden" },
        cell: ({ row }) => <span className="block max-w-56 truncate text-ink-soft" title={row.original.note || undefined}>{row.original.note}</span>,
      },
      {
        id: "lastVisit",
        accessorKey: "lastVisit",
        header: "최근 방문",
        meta: { align: "right" },
        sortDescFirst: true,
        cell: ({ row }) => <span className="num whitespace-nowrap">{formatDay(row.original.lastVisit)}</span>,
      },
    );
    return cols;
  }, [manager]);

  const sorting: SortingState = [{ id: params.sort, desc: params.dir === "desc" }];

  async function doExport() {
    if (exporting) return;
    // 검색칸에 적은 그대로 내보낸다. 아직 목록에 반영되기 전이면 목록도 같이 맞춘다.
    const scope = q.trim();
    if (scope !== params.q) {
      lastUrlQ.current = scope;
      latestUpdate.current({ q: scope });
    }
    setExporting(true);
    try {
      const [rows, { downloadBytes, writeSheet }] = await Promise.all([
        exportCustomers({ q: scope, status: params.status }),
        import("../../lib/xlsx"),
      ]);
      const header = manager
        ? ["이름", "생년월일", "성별", "상태", "행정구역", "주소", "전화번호", "보조 전화번호", "이용자구분", "이용자분류", "비고", "최근 방문"]
        : ["이름", "생년월일", "성별", "행정구역", "주소", "전화번호", "보조 전화번호", "비고", "최근 방문"];
      const body = rows.map((c) => {
        const base = [c.name, c.birth ?? "", c.gender ?? ""];
        const tail = [c.region1, c.address, formatPhone(c.phonePrimary).replace(/^-$/, ""), formatPhone(c.phoneSecondary).replace(/^-$/, "")];
        return manager
          ? [...base, c.status ?? "", ...tail, c.userType ?? "", c.category ?? "", c.note, c.lastVisit ?? ""]
          : [...base, ...tail, c.note, c.lastVisit ?? ""];
      });
      downloadBytes(
        writeSheet({ sheetName: "고객", header, rows: body, widths: header.map((h) => (h === "주소" ? 36 : h === "비고" ? 28 : 13)) }),
        `고객_${todayKst()}.xlsx`,
      );
    } catch (err) {
      toastError(err, "내보내지 못했어요. 잠시 뒤 다시 시도하세요.");
    } finally {
      setExporting(false);
    }
  }

  const filtered = params.q !== "" || params.status !== "";
  return (
    <>
      <PageHeader
        title="고객"
        description={manager ? undefined : "지원 중인 고객만 보여요. 추가·고치기·지우기는 관리직 승인 뒤 반영돼요."}
        actions={
          <>
            <Button onClick={() => setImporting(true)}>엑셀 올리기</Button>
            <Button pending={exporting} onClick={() => void doExport()}>
              내보내기
            </Button>
            <Button variant="primary" onClick={() => setEditor({ kind: "new" })}>
              고객 추가
            </Button>
          </>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative min-w-0 flex-1 basis-72">
          <label htmlFor="customer-q" className="sr-only">
            고객 찾기
          </label>
          <input
            id="customer-q"
            type="search"
            autoComplete="off"
            spellCheck={false}
            placeholder="이름, 전화번호 뒷자리, 생년월일, 행정구역, 비고…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className={inputClass(false, "h-11 text-base")}
          />
        </div>
        {manager && (
          <div role="group" aria-label="상태로 거르기" className="inline-flex rounded-ctl border border-line bg-paper p-0.5">
            {(["", ...STATUSES] as const).map((s) => (
              <button
                key={s || "all"}
                type="button"
                aria-pressed={params.status === s}
                onClick={() => update({ status: s })}
                className={cn(
                  "h-9 rounded-[4px] px-3 text-[15px] font-semibold transition-[background-color,color] duration-150 ease-out",
                  params.status === s ? "bg-leaf text-white" : "text-ink-soft hover:bg-husk hover:text-ink",
                )}
              >
                {s || "전체"}
              </button>
            ))}
          </div>
        )}
      </div>

      {list.isError ? (
        <div role="alert" className="rounded-panel border border-line bg-paper px-6 py-10 text-center">
          <p className="font-semibold">고객 목록을 불러오지 못했어요.</p>
          <Button className="mt-4" onClick={() => void list.refetch()}>
            다시 불러오기
          </Button>
        </div>
      ) : (
        <DataTable
          label="고객 목록"
          columns={columns}
          data={data?.customers}
          getRowId={(c) => String(c.id)}
          loading={list.isPending}
          refreshing={list.isFetching && !list.isPending}
          pageSize={data?.pageSize ?? 50}
          empty={
            filtered ? (
              "찾는 고객이 없어요. 다른 낱말로 찾아보세요."
            ) : (
              <span>
                아직 고객이 없어요.{" "}
                <button type="button" className="font-semibold text-leaf underline underline-offset-4" onClick={() => setImporting(true)}>
                  엑셀로 올리기
                </button>
              </span>
            )
          }
          server={{
            total: data?.total ?? 0,
            pageIndex: params.page - 1,
            onPageChange: (i) => update({ page: i + 1 }),
            sorting,
            onSortingChange: (s) => {
              const first = s[0];
              // 세 번째 누르면 정렬이 풀리는데, 서버 목록은 늘 정렬돼 있으니 기본(이름순)으로.
              if (!first) update({ sort: "name", dir: "asc" });
              else update({ sort: first.id as SortKey, dir: first.desc ? "desc" : "asc" });
            },
          }}
        />
      )}

      <CustomerEditor target={editor} manager={manager} onClose={() => setEditor(null)} onOpen={(id) => setEditor({ kind: "edit", id })} />
      <ImportDialog open={importing} onOpenChange={setImporting} manager={manager} />
    </>
  );
}
