import type { ColumnDef, SortingState } from "@tanstack/react-table";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { Navigate, useLocation, useMatch, useSearchParams, type BlockerFunction } from "react-router";
import { customersKey, exportCustomers, STATUSES, useCustomerList, type CustomerStatus, type CustomerView, type ListParams, type SortKey } from "../../api/customers";
import { useActiveMe } from "../../app/Gate";
import { Button, IconButton } from "../../components/Button";
import { DataTable, useRowPlace } from "../../components/DataTable";
import { EmptyState } from "../../components/EmptyState";
import { ErrorBox } from "../../components/ErrorBox";
import { inputClass } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { Kbd } from "../../components/Kbd";
import { Note } from "../../components/Note";
import { PageHeader } from "../../components/PageHeader";
import { Segmented } from "../../components/Segmented";
import { FillPage, SplitView } from "../../components/SidePanel";
import { toastError } from "../../components/toast";
import { useJustAdded } from "../../lib/addMany";
import { searchDelay } from "../../lib/chosung";
import { cn } from "../../lib/cn";
import { formatDay, formatPhone, todayKst } from "../../lib/format";
import { josa } from "../../lib/josa";
import { useSearchAgain } from "../../lib/useSearchAgain";
import { useSlashFocus } from "../../lib/useSlashFocus";
import { useKeepSaved } from "../../lib/savedRows";
import { CustomerEditor, type EditorTarget } from "./CustomerEditor";
import { ImportPage } from "./ImportPage";
import { StatusTag } from "./StatusTag";
import { useCustomerNav } from "./useCustomerNav";
import { useChangeEffect } from "../../lib/useChangeEffect";
import { useLeaveBlocker } from "../../lib/useLeaveBlocker";

const SORTS: SortKey[] = ["name", "birth", "region1", "lastVisit"];
/** 처음 순서: 이름 ㄱㄴㄷ순. 주소에는 적지 않는다. */
const DEFAULT_SORT = { sort: "name", dir: "asc" } as const;
/** ↑↓를 누르고 있을 때 지나가는 고객마다 새로 받지 않게, 잠깐 멈춘 줄만 판에 연다. */
const FOLLOW_MS = 120;
const STATUS_OPTIONS = [{ value: "", label: "전체" }, ...STATUSES.map((s) => ({ value: s, label: s }))] as const;

/**
 * 주소의 찾는 조건을 읽는다. 잘못된 값은 기본값으로.
 * 책임자의 상태는 적지 않으면 지원(예전 앱처럼 평소엔 지원 고객만), 모두 보려면 status=all.
 */
function readParams(sp: URLSearchParams, manager: boolean): ListParams {
  const sort = sp.get("sort") as SortKey | null;
  const status = sp.get("status");
  const page = Number(sp.get("page"));
  const sorted = sort !== null && SORTS.includes(sort);
  return {
    q: sp.get("q") ?? "",
    literal: sp.has("literal") || undefined,
    status: !manager || status === "all" ? "" : (STATUSES as readonly string[]).includes(status ?? "") ? (status as CustomerStatus) : "지원",
    sort: sorted ? sort : DEFAULT_SORT.sort,
    dir: sorted ? (sp.get("dir") === "desc" ? "desc" : "asc") : DEFAULT_SORT.dir,
    page: Number.isInteger(page) && page > 1 ? page : 1,
  };
}

function writeParams(p: ListParams, manager: boolean): URLSearchParams {
  const s = new URLSearchParams();
  if (p.q) s.set("q", p.q);
  if (p.q && p.literal) s.set("literal", "1");
  if (manager && p.status !== "지원") s.set("status", p.status || "all");
  if (p.sort !== DEFAULT_SORT.sort || p.dir !== DEFAULT_SORT.dir) {
    s.set("sort", p.sort);
    if (p.dir !== "asc") s.set("dir", p.dir);
  }
  if (p.page > 1) s.set("page", String(p.page));
  return s;
}

/** 고친 채 떠나려 할 때, 버리는 단추가 무엇을 하는지. */
const leaveLabel = (to: string) => (/^\/customers\/\d+$/.test(to) ? "버리고 그 고객 열기" : to === "/customers" ? "버리고 닫기" : "버리고 이동");
const NONE: readonly string[] = [];

/** 고객 탭. 열린 판은 주소에 남는다: /customers/:id(고객 정보), /customers/new(추가), /customers/import(엑셀 올리기). */
export function CustomersPage() {
  const sub = useMatch("/customers/:sub")?.params.sub;
  const { search } = useLocation();
  // 엑셀 올리기에서 돌아오면(뒤로 가기 포함) 그 화면을 연 단추로 초점을 돌려준다. 목록의 효과가 먼저 읽고, 그 뒤에 여기서 지운다.
  const fromImport = useRef(false);
  useEffect(() => {
    fromImport.current = sub === "import";
  }, [sub]);
  if (sub === "import") return <ImportPage />;
  if (sub !== undefined && sub !== "new" && !/^[1-9]\d{0,14}$/.test(sub)) return <Navigate to={{ pathname: "/customers", search }} replace />;
  return <CustomerList target={sub === undefined ? null : sub === "new" ? { kind: "new" } : { kind: "edit", id: Number(sub) }} fromImport={fromImport} />;
}

function CustomerList({ target, fromImport }: { target: EditorTarget | null; /** 엑셀 올리기에서 막 돌아왔는지. */ fromImport: RefObject<boolean> }) {
  const me = useActiveMe();
  const manager = me.user.role === "manager";
  const nav = useCustomerNav();
  const location = useLocation();
  const [sp, setSp] = useSearchParams();
  const params = readParams(sp, manager);
  // 방금 추가했으면 그 고객들을 맨 앞에 둔다(이름 순서로는 어디 있는지 찾아야 한다). 찾는 조건을 바꾸면 푼다.
  const added = useJustAdded();
  const list = useCustomerList(added.ids.length ? { ...params, first: added.ids } : params);
  useKeepSaved("customers", !list.isSuccess);
  const [exporting, setExporting] = useState(false);
  const openId = target?.kind === "edit" ? target.id : null;

  const searchRef = useRef<HTMLInputElement>(null);
  const focusRows = useRef<(() => void) | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useSlashFocus(searchRef);

  const update = (patch: Partial<ListParams>) => {
    if (patch.page === undefined) added.clear();
    // 판이 열려 있으면 그 판을 연 길(state)을 지킨 채 조건만 바꾼다.
    // 여기서 새로 찾는 말은 초성으로도 찾는다.
    const literal = params.literal && (patch.q ?? params.q) === params.q;
    setSp(writeParams({ ...params, page: 1, ...patch, literal }, manager), { replace: true, state: location.state });
  };
  // 검색어 타이머가 그사이 바뀐 상태·정렬을 되돌리지 않도록, 늘 마지막 화면의 update를 부른다.
  const latestUpdate = useRef(update);
  useEffect(() => {
    latestUpdate.current = update;
  });

  // 검색어는 잠깐 멈췄을 때 주소에 반영한다. 같은 말로 다시 찾으면(Enter) 새로 받는다.
  const fresh = useSearchAgain([...customersKey, "list"]);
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
      fresh.forget(q.trim());
      lastUrlQ.current = q.trim();
      latestUpdate.current({ q: q.trim() });
    }, searchDelay(q));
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

  // ── 판 ─────────────────────────────────────────────
  const dirtyRef = useRef(false);
  /** 표에서 ↑↓로 넘겨 보는 중이면 false: 판이 고객을 바꿔도 초점은 표에 둔다. */
  const takeFocus = useRef(true);
  const panelFocus = useRef<(() => void) | null>(null);
  const follow = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(follow.current), []);

  // 고친 채로 다른 고객·다른 탭·뒤로 가기를 하면 멈추고 판 아래에서 묻는다. 찾는 조건만 바뀌는 것은 막지 않는다.
  const blocker = useLeaveBlocker(
    useCallback<BlockerFunction>(({ currentLocation, nextLocation }) => dirtyRef.current && currentLocation.pathname !== nextLocation.pathname, []),
  );
  const leave = blocker.state === "blocked" ? { go: () => blocker.proceed(), stay: () => blocker.reset(), label: leaveLabel(blocker.location.pathname), at: blocker.location } : null;

  const open = (to: number | "new", focus = true) => {
    clearTimeout(follow.current);
    takeFocus.current = focus;
    if (to === openId || (to === "new" && target?.kind === "new")) {
      if (focus) panelFocus.current?.();
    } else nav.open(`/customers/${to}`, target !== null);
  };
  const openLatest = useRef(open);
  useEffect(() => {
    openLatest.current = open;
  });

  // 판을 닫으면 표의 그 줄로(지웠으면 다음 줄로), 추가하던 판이면 '고객 추가' 단추로 초점을 돌려준다.
  const returnTo = useRef<string | null>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const importRef = useRef<HTMLButtonElement>(null);
  const inPlaceOf = useRowPlace(listRef, data?.customers.map((c) => String(c.id)) ?? NONE, JSON.stringify(data?.asked), () => searchRef.current?.focus());
  const returnFocus = () => {
    if (returnTo.current === "new") {
      addRef.current?.focus();
      return;
    }
    const row = [...(listRef.current?.querySelectorAll<HTMLElement>("tr[data-row]") ?? [])].find((r) => r.dataset.row === returnTo.current);
    // 저장해서 그 줄이 이미 빠졌으면 그 자리에 온 줄로.
    (row ?? (returnTo.current ? inPlaceOf(returnTo.current) : undefined) ?? searchRef.current)?.focus();
  };
  const panelKey = target === null ? null : target.kind === "new" ? "new" : String(target.id);
  const wasOpen = useRef(false);
  useChangeEffect(() => {
    if (panelKey) returnTo.current = panelKey;
    else if (wasOpen.current) returnFocus();
    // 들어오면 커서는 찾기 칸에.
    else (fromImport.current ? importRef.current : searchRef.current)?.focus();
    wasOpen.current = panelKey !== null;
  }, [panelKey]);

  const onDeleted = (id: number) => {
    const rows = data?.customers ?? [];
    const i = rows.findIndex((c) => c.id === id);
    const next = i < 0 ? undefined : (rows[i + 1] ?? rows[i - 1]);
    returnTo.current = next ? String(next.id) : null;
  };

  // ── 표 ─────────────────────────────────────────────
  const split = target !== null;
  const columns = useMemo<ColumnDef<CustomerView>[]>(() => {
    // 판이 열리면 표가 좁아져 다섯 칸만 남긴다. 창까지 좁으면 덜 중요한 칸부터 감춘다. 앞의 네 칸은 열려도 닫혀도 같은 폭이라 제자리에 있는다.
    const cols: (ColumnDef<CustomerView> | false)[] = [
      {
        id: "name",
        accessorKey: "name",
        header: "이름",
        meta: { className: cn("w-[136px] min-[1800px]:w-[180px]", split && "max-[1359px]:w-auto") },
        cell: ({ row }) => <span className="block truncate font-bold">{row.original.name}</span>,
      },
      {
        id: "birth",
        accessorKey: "birth",
        header: "생년월일",
        meta: { className: "w-[168px] min-[1800px]:w-[190px]" },
        cell: ({ row: { original: c } }) => (
          <span className="num whitespace-nowrap">
            {c.birth ? formatDay(c.birth) : <span className="text-mut">없음</span>}
            {c.gender && <span className="text-mut"> · {c.gender}</span>}
          </span>
        ),
      },
      manager && {
        id: "status",
        header: "상태",
        enableSorting: false,
        meta: { className: cn("w-[96px] min-[1800px]:w-[110px]", split && "max-[1359px]:hidden") },
        cell: ({ row }) => row.original.status && <StatusTag status={row.original.status} />,
      },
      {
        id: "region1",
        accessorKey: "region1",
        header: "행정구역",
        meta: { className: cn("w-[124px] min-[1800px]:w-[160px]", split && "max-[1599px]:hidden") },
        cell: ({ row }) => <span className="block truncate">{row.original.region1}</span>,
      },
      !split && {
        id: "address",
        header: "주소",
        enableSorting: false,
        // 창이 좁아지면 주소, 이용자분류, 비고, 이용자구분 순으로 감춘다. 비고에 늘 110px 넘게 남는 폭만 쓴다.
        meta: { className: manager ? "w-[150px] min-[1900px]:w-[168px] max-[1699px]:hidden" : "w-[148px] min-[1440px]:w-[200px] min-[1700px]:w-[320px] max-[1279px]:hidden" },
        cell: ({ row }) => (
          <span className="block truncate" title={row.original.address || undefined}>
            {row.original.address}
          </span>
        ),
      },
      !split && {
        id: "phone",
        header: "전화번호",
        enableSorting: false,
        meta: { className: "w-[148px] min-[1900px]:w-[170px]" },
        cell: ({ row: { original: c } }) => (
          // 보조 번호만 있는 분은 그 번호를 보인다. 연락할 길이 있는데 "없음"이면 다시 묻게 된다.
          <span className="num whitespace-nowrap">{c.phonePrimary || c.phoneSecondary ? formatPhone(c.phonePrimary || c.phoneSecondary) : <span className="text-mut">없음</span>}</span>
        ),
      },
      !split &&
        manager && {
          id: "type",
          header: "이용자구분",
          enableSorting: false,
          meta: { className: "w-[194px] min-[1900px]:w-[210px] max-[1279px]:hidden" },
          cell: ({ row }) => <span className="block truncate">{row.original.userType}</span>,
        },
      !split &&
        manager && {
          id: "category",
          header: "이용자분류",
          enableSorting: false,
          meta: { className: "w-[128px] max-[1529px]:hidden" },
          cell: ({ row }) => (
            <span className="block truncate" title={row.original.category || undefined}>
              {row.original.category}
            </span>
          ),
        },
      !split && {
        id: "note",
        header: "비고",
        enableSorting: false,
        meta: { className: manager ? "max-[1439px]:hidden" : "max-[1199px]:hidden" },
        cell: ({ row }) => (
          <span className="block truncate text-mut" title={row.original.note || undefined}>
            {row.original.note}
          </span>
        ),
      },
      {
        id: "lastVisit",
        accessorKey: "lastVisit",
        header: "최근 방문",
        // 비고가 숨는 좁은 창과 판이 열린 때는 이 열이 남는 자리를 갖는다.
        meta: { className: split ? "max-[1439px]:hidden" : cn("min-[1900px]:w-[150px]", manager ? "min-[1440px]:w-[132px]" : "min-[1200px]:w-[132px]") },
        cell: ({ row: { original: c } }) => (
          <span className="num whitespace-nowrap">{c.lastVisit ? formatDay(c.lastVisit) : <span className="text-mut">기록 없음</span>}</span>
        ),
      },
    ];
    return cols.filter((c) => c !== false);
  }, [manager, split]);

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
        exportCustomers({ q: scope, literal: params.literal && scope === params.q, status: params.status }),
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
      toastError(err, "내보내지 못했어요. 잠시 뒤 다시 눌러 주세요.");
    } finally {
      setExporting(false);
    }
  }

  const goImport = () => nav.open("/customers/import", target !== null);

  return (
    <FillPage>
      <PageHeader
        title="고객"
        actions={
          <>
            <Button ref={importRef} icon="ul" onClick={goImport}>
              엑셀 올리기
            </Button>
            <Button icon="dl" pending={exporting} onClick={() => void doExport()}>
              내보내기
            </Button>
            <Button ref={addRef} variant="primary" icon="plus" onClick={() => open("new")}>
              고객 추가
            </Button>
          </>
        }
      />
      <SplitView
        panel={
          target && (
            <CustomerEditor
              // 창구에서 찾다가 왔으면 찾던 이름이 따라온다.
              target={target.kind === "new" ? { ...target, name: (location.state as { name?: string } | null)?.name } : target}
              manager={manager}
              onClose={() => {
                // ↑↓로 옮기자마자 닫으면, 기다리던 '그 줄 열기'가 판을 다시 열지 않게.
                clearTimeout(follow.current);
                nav.close();
              }}
              onOpen={(id) => {
                takeFocus.current = true;
                nav.open(`/customers/${id}`, true);
              }}
              leave={leave}
              dirtyRef={dirtyRef}
              takeFocusRef={takeFocus}
              focusRef={panelFocus}
              restoreFocus={returnFocus}
              onDeleted={onDeleted}
              onCreated={(ids, anyStatus) => {
                added.add(ids);
                nav.closeToAdded(anyStatus);
              }}
            />
          )
        }
      >
        {!manager && (
          <Note>지원 중인 고객만 보여요. 비고는 바로 고쳐지고, 추가·다른 칸 고치기·지우기는 책임자가 승인하면 반영돼요.</Note>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <div data-grow className="relative min-w-0 flex-1 basis-60">
            <label htmlFor="customer-q" className="sr-only">
              고객 찾기
            </label>
            <Icon name="search" size={18} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-mut" />
            <input
              ref={searchRef}
              id="customer-q"
              type="search"
              autoComplete="off"
              spellCheck={false}
              maxLength={60}
              placeholder="고객 검색하기"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter" && !e.repeat && q.trim() === params.q) fresh.again();
                if (e.key !== "ArrowDown") return;
                e.preventDefault();
                focusRows.current?.();
              }}
              className={inputClass(false, "pr-11 pl-10 [&::-webkit-search-cancel-button]:hidden")}
            />
            {q && (
              <IconButton
                icon="x"
                size="sm"
                label="지우기"
                className="absolute top-1/2 right-2 -translate-y-1/2"
                onClick={() => {
                  setQ("");
                  searchRef.current?.focus();
                }}
              />
            )}
          </div>
          {manager && <Segmented label="상태로 거르기" hideLabel value={params.status} options={STATUS_OPTIONS} onChange={(status) => update({ status })} />}
        </div>

        <div ref={listRef} className="flex min-h-0 flex-1 flex-col">
          {list.isError && !data?.total ? (
            <StateCard>
              <ErrorBox title="고객 목록을 불러오지 못했어요" onRetry={() => void list.refetch()} retrying={list.isFetching} />
            </StateCard>
          ) : data && data.total === 0 ? (
            <StateCard busy={list.isFetching}>
              <NoCustomers asked={data.asked} manager={manager} onImport={goImport} onAdd={() => open("new")} />
            </StateCard>
          ) : (
            <DataTable
              fill
              label="고객 목록"
              tableClass={cn("table-fixed", !split && "min-w-[800px]")}
              sideScroll={split ? undefined : "@max-[800px]:overflow-x-auto"}
              savedList="customers"
              stale={list.isError}
              closeGaps
              outdated={list.isPlaceholderData}
              unit="명"
              columns={columns}
              data={data?.customers}
              getRowId={(c) => String(c.id)}
              loading={list.isPending}
              refreshing={list.isFetching && !list.isPending}
              pageSize={data?.pageSize ?? 50}
              pageResetKey={`${params.status}/${params.q}`}
              isSelected={split ? (c) => c.id === openId : undefined}
              onOpenRow={(c) => open(c.id)}
              onMoveRow={
                openId === null
                  ? undefined
                  : (c) => {
                      clearTimeout(follow.current);
                      follow.current = setTimeout(() => openLatest.current(c.id, false), FOLLOW_MS);
                    }
              }
              focusRowsRef={focusRows}
              compactPager={split}
              footHint={
                <>
                  <Kbd keys={["↑", "↓"]} /> 옮기기 · <Kbd keys={["Enter"]} /> 열기 · <Kbd keys={["/"]} /> 찾기
                </>
              }
              server={{
                total: data?.total ?? 0,
                pageIndex: params.page - 1,
                onPageChange: (i) => update({ page: i + 1 }),
                sorting,
                onSortingChange: (s) => {
                  const first = s[0];
                  if (first) update({ sort: first.id as SortKey, dir: first.desc ? "desc" : "asc" });
                },
              }}
            />
          )}
        </div>
      </SplitView>
    </FillPage>
  );
}

/** 목록 자리에 상태 하나를 채우는 판. */
function StateCard({ children, busy }: { children: ReactNode; busy?: boolean }) {
  return (
    <div aria-busy={busy || undefined} className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto rounded-panel bg-surface p-4 shadow-card">
      {children}
    </div>
  );
}

function NoCustomers({ asked, manager, onImport, onAdd }: { asked: ListParams; manager: boolean; onImport: () => void; onAdd: () => void }) {
  if (asked.q) {
    if (!manager)
      return (
        <div role="status">
          <EmptyState title="찾는 고객이 없어요">다른 낱말로 찾아보세요.</EmptyState>
        </div>
      );
    return (
      <div role="status">
        <EmptyState title={`${josa(`‘${asked.q}’`, "(으)로")} 찾은 고객이 없어요`}>
          {`다른 낱말로 찾아보세요.${asked.status ? ` \n${josa(asked.status, "이/가")} 아닌 고객은 위에서 ‘전체’를 골라 찾아요.` : ""}`}
        </EmptyState>
      </div>
    );
  }
  if (asked.status !== "" && asked.status !== "지원")
    return (
      <div role="status">
        <EmptyState title={`상태가 ‘${asked.status}’인 고객이 없어요`}>위에서 ‘전체’를 고르면 모든 고객이 보여요.</EmptyState>
      </div>
    );
  return (
    <div role="status">
      <EmptyState
        title="아직 고객이 없어요"
        action={
          <span className="flex justify-center gap-2">
            <Button size="sm" onClick={onImport}>
              엑셀 올리기
            </Button>
            <Button size="sm" variant="primary" icon="plus" onClick={onAdd}>
              고객 추가
            </Button>
          </span>
        }
      >
        엑셀로 명단을 올리거나 한 명씩 추가해요.
      </EmptyState>
    </div>
  );
}
