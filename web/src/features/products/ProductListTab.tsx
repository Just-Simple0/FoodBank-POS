import type { ColumnDef, SortingState } from "@tanstack/react-table";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { DEFAULT_PRODUCT_SORT, exportProducts, productsKey, useProductList, type ProductListParams, type ProductSort, type ProductView } from "../../api/products";
import { useCategories } from "../../api/provision";
import { Button, IconButton } from "../../components/Button";
import { CategoryTag } from "../../components/CategoryTag";
import { DataTable, useRowPlace } from "../../components/DataTable";
import { EmptyState } from "../../components/EmptyState";
import { ErrorBox } from "../../components/ErrorBox";
import { inputClass, selectClass } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { Kbd } from "../../components/Kbd";
import { Note } from "../../components/Note";
import { SplitView } from "../../components/SidePanel";
import { Tag } from "../../components/Tag";
import { toastError, toastSuccess } from "../../components/toast";
import { useJustAdded } from "../../lib/addMany";
import { searchDelay } from "../../lib/chosung";
import { cn } from "../../lib/cn";
import { formatCount, formatDay, todayKst } from "../../lib/format";
import { particle } from "../../lib/josa";
import { formatPoints } from "../../lib/points";
import { useSearchAgain } from "../../lib/useSearchAgain";
import { useSlashFocus } from "../../lib/useSlashFocus";
import { useKeepSaved } from "../../lib/savedRows";
import { isStoreBarcode } from "./ean";
import { ProductPanel, type ProductTarget } from "./ProductPanel";
import { StateCard } from "./StateCard";
import { useChangeEffect } from "../../lib/useChangeEffect";

const SORTS: ProductSort[] = ["name", "category", "price", "barcode", "created"];
/** 분류 고르기에서 '분류 없음'을 뜻하는 값(분류 이름은 비어 있을 수 없어 겹치지 않는다). */
const NONE = "";
const ALL = "*";
/** ↑↓를 누르고 있을 때 지나가는 상품마다 새로 받지 않게, 잠깐 멈춘 줄만 판에 연다(고객 탭과 같음). */
const FOLLOW_MS = 120;
const NO_ROWS: readonly string[] = [];
/** 판이나 화면을 닫으면 초점이 돌아올 단추. */
export const LIST_BUTTONS = { new: "product-add", import: "product-import", "print-barcodes": "product-print" } as const;

/** 주소의 검색 조건을 읽는다. 잘못된 값은 기본값으로. */
function readParams(sp: URLSearchParams): ProductListParams {
  const sort = sp.get("sort") as ProductSort | null;
  const page = Number(sp.get("page"));
  const validSort = sort !== null && SORTS.includes(sort);
  return {
    q: sp.get("q") ?? "",
    literal: sp.has("literal") || undefined,
    category: sp.get("category") ?? "",
    uncategorized: sp.get("uncategorized") === "1",
    dup: sp.get("dup") === "1",
    nobc: sp.get("nobc") === "1",
    sort: validSort ? sort : DEFAULT_PRODUCT_SORT.sort,
    dir: validSort ? (sp.get("dir") === "desc" ? "desc" : "asc") : DEFAULT_PRODUCT_SORT.dir,
    page: Number.isInteger(page) && page > 1 ? page : 1,
  };
}

/** 판을 열 때 주소 기록에 함께 두는 것. */
interface PanelState {
  /** 목록에서 연 판이면 그때 목록의 검색 조건. 그대로면 닫을 때 뒤로 가서, 뒤로 가기를 헛되이 누르지 않게 한다. */
  from?: string;
  /** 표에서 ↑↓로 훑으며 바꿔 연 판. 초점은 표에 둔다. */
  browsing?: boolean;
}

export function ProductListTab({
  manager,
  target,
  returnTo,
}: {
  manager: boolean;
  target: ProductTarget | null;
  /** 엑셀 올리기·바코드 인쇄 화면에서 돌아왔으면 초점을 둘 단추. */
  returnTo: RefObject<string | null>;
}) {
  const [sp, setSp] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const state = (location.state ?? {}) as PanelState;
  const params = readParams(sp);
  // 방금 추가했으면 그 상품들을 맨 앞에 둔다(이름 순서로는 어디 있는지 찾아야 한다). 찾는 조건을 바꾸면 푼다.
  const added = useJustAdded();
  const list = useProductList(added.ids.length ? { ...params, first: added.ids } : params);
  useKeepSaved("products", !list.isSuccess);
  const categories = useCategories();
  const [exporting, setExporting] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const focusRows = useRef<(() => void) | null>(null);
  useSlashFocus(searchRef);
  const data = list.data;
  const openId = target?.kind === "edit" ? target.id : null;

  const update = (patch: Partial<ProductListParams>) => {
    if (patch.page === undefined) added.clear();
    const next = { ...params, page: 1, ...patch };
    const s = new URLSearchParams();
    if (next.q) s.set("q", next.q);
    // 여기서 새로 찾는 말은 초성으로도 찾는다.
    if (next.q && next.literal && next.q === params.q) s.set("literal", "1");
    if (next.uncategorized) s.set("uncategorized", "1");
    else if (next.category) s.set("category", next.category);
    if (next.dup) s.set("dup", "1");
    if (next.nobc) s.set("nobc", "1");
    if (next.sort !== DEFAULT_PRODUCT_SORT.sort || next.dir !== DEFAULT_PRODUCT_SORT.dir) {
      s.set("sort", next.sort);
      s.set("dir", next.dir);
    }
    if (next.page > 1) s.set("page", String(next.page));
    setSp(s, { replace: true, state: location.state });
  };
  const latestUpdate = useRef(update);
  useEffect(() => {
    latestUpdate.current = update;
  });

  // ── 판 열고 닫기(주소에 남는다: /products/:id, /products/new) ──
  const panelFocus = useRef<(() => void) | null>(null);
  const follow = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(follow.current), []);
  function openPanel(path: string, browsing = false) {
    clearTimeout(follow.current);
    // 이미 열린 상품이면 판의 칸으로 들어간다.
    if (path === String(openId)) {
      if (!browsing) panelFocus.current?.();
      return;
    }
    const next: PanelState = { from: target ? state.from : location.search, browsing };
    // 판이 열린 채 다른 상품으로 바꿀 때는 기록을 늘리지 않는다. 뒤로 가기 한 번이면 판이 닫힌다.
    void navigate({ pathname: `/products/${path}`, search: location.search }, { state: next, replace: target !== null });
  }
  const openLatest = useRef(openPanel);
  useEffect(() => {
    openLatest.current = openPanel;
  });
  function closePanel() {
    // ↑↓로 옮기자마자 닫으면, 기다리던 '그 줄 열기'가 판을 다시 열지 않게.
    clearTimeout(follow.current);
    if (state.from === location.search) void navigate(-1);
    else void navigate({ pathname: "/products", search: location.search }, { replace: true });
  }

  /** 추가한 뒤: 새 상품이 맨 위에 보이게 찾는 조건을 모두 풀고 목록으로. */
  function onCreated(ids: number[]) {
    added.add(ids);
    if (location.search === "") closePanel();
    else void navigate({ pathname: "/products" }, { replace: true });
  }

  /** 판을 닫은 뒤 초점을 둘 곳. 지웠으면 다음 줄. */
  const focusNext = useRef<number | null>(null);
  const prevTarget = useRef<ProductTarget | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inPlaceOf = useRowPlace(listRef, data?.products.map((p) => String(p.id)) ?? NO_ROWS, JSON.stringify(data?.asked), () => searchRef.current?.focus());
  useChangeEffect(() => {
    const prev = prevTarget.current;
    prevTarget.current = target;
    if (target) return;
    // 처음 들어오면 커서는 찾기 칸에.
    if (!prev) {
      const button = returnTo.current ? document.getElementById(returnTo.current) : null;
      returnTo.current = null;
      (button ?? searchRef.current)?.focus();
      return;
    }
    const rowId = focusNext.current ?? (prev.kind === "edit" ? prev.id : null);
    focusNext.current = null;
    // 저장해서 그 줄이 이미 빠졌으면 그 자리에 온 줄로.
    const back = rowId !== null ? (document.querySelector<HTMLElement>(`tr[data-row="${rowId}"]`) ?? inPlaceOf(String(rowId))) : document.getElementById(LIST_BUTTONS.new);
    (back ?? searchRef.current)?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target?.kind, openId]);
  function onDeleted() {
    const rows = data?.products ?? [];
    const i = rows.findIndex((p) => p.id === openId);
    focusNext.current = i < 0 ? null : ((rows[i + 1] ?? rows[i - 1])?.id ?? null);
    closePanel();
  }

  // ── 찾기 ──
  // 검색어는 잠깐 멈췄을 때 주소에 반영한다. Enter(바코드 리더기)는 바로. 같은 바코드를 또 찍으면 그사이 등록됐을 수 있으니 새로 받는다.
  const fresh = useSearchAgain([...productsKey, "list"]);
  const [q, setQ] = useState(params.q);
  const lastUrlQ = useRef(params.q);
  useEffect(() => {
    if (params.q !== lastUrlQ.current) {
      lastUrlQ.current = params.q;
      setQ(params.q);
    }
  }, [params.q]);
  function search(value: string) {
    fresh.forget(value);
    lastUrlQ.current = value;
    latestUpdate.current({ q: value });
  }
  useEffect(() => {
    if (q.trim() === params.q) return;
    const t = setTimeout(() => search(q.trim()), searchDelay(q));
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);
  function clearSearch() {
    setQ("");
    if (params.q) search("");
    searchRef.current?.focus();
  }
  /** 거르기를 모두 푼다. 찾던 말로 없었던 때는 그 말(keep)로 다시 찾는다. */
  function clearFilters(keep = "") {
    setQ(keep);
    lastUrlQ.current = keep;
    update({ q: keep, category: "", uncategorized: false, dup: false, nobc: false });
    searchRef.current?.focus();
  }

  // 보던 쪽이 없어지면(지운 뒤 등) 마지막 쪽으로.
  useEffect(() => {
    if (!data) return;
    const last = Math.max(1, Math.ceil(data.total / data.pageSize));
    if (params.page > last) update({ page: last });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, params.page]);

  // 겹침·바코드 없음만 보다가 다 정리했으면 알리고 전체 목록으로.
  const dupCount = data?.duplicateBarcodes ?? 0;
  const nobcCount = data?.missingBarcodes ?? 0;
  const cleaning = useRef<"dup" | "nobc" | null>(null);
  useEffect(() => {
    if (!data) return;
    const what = params.dup ? "dup" : params.nobc ? "nobc" : null;
    if (!what) {
      cleaning.current = null;
      return;
    }
    if ((what === "dup" ? data.duplicateBarcodes : data.missingBarcodes) > 0) {
      cleaning.current = what;
      return;
    }
    // 정리하던 것이 있었을 때만 알린다(처음부터 없었으면 거르기만 푼다).
    if (cleaning.current === what) toastSuccess(what === "dup" ? "겹친 바코드를 모두 정리했어요." : "바코드 없는 상품을 모두 정리했어요.");
    cleaning.current = null;
    update({ dup: false, nobc: false, ...DEFAULT_PRODUCT_SORT });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, params.dup, params.nobc]);

  const open = target !== null;
  const columns = useMemo<ColumnDef<ProductView>[]>(
    // 넓은 폭은 등록일까지 있는 목록이면 1140px부터: 그보다 좁으면 바코드 열이 모자라 '가게용'이 다음 줄로 떨어지고 줄이 높아진다.
    () => [
      {
        id: "name",
        accessorKey: "name",
        header: "상품 이름",
        meta: { className: open ? "@min-[980px]:w-[440px]" : "@min-[1140px]:w-[440px]" },
        cell: ({ row }) => <span className="font-bold">{row.original.name}</span>,
      },
      {
        id: "category",
        accessorKey: "category",
        header: "분류",
        // 좁아지면 덜 중요한 칸부터 감춘다(표가 놓인 자리의 너비 기준).
        meta: { className: cn("w-[124px] @min-[680px]:w-[140px] @max-[520px]:hidden", open ? "@min-[980px]:w-[190px]" : "@min-[1140px]:w-[190px]") },
        cell: ({ row }) => (row.original.category ? <CategoryTag name={row.original.category} /> : <span className="text-mut">없음</span>),
      },
      {
        id: "price",
        accessorKey: "price",
        header: "점수",
        meta: { align: "right", className: cn("w-[84px] @min-[680px]:w-[96px] @max-[400px]:hidden", open ? "@min-[980px]:w-[130px]" : "@min-[1140px]:w-[130px]") },
        cell: ({ row }) => <span className="num whitespace-nowrap">{formatPoints(row.original.price)}점</span>,
      },
      {
        id: "barcode",
        accessorKey: "barcode",
        header: "바코드",
        // 넓으면 이름 대신 이 열이 남는 자리를 갖는다. 판이 열려도 앞의 네 칸이 제자리에 있게.
        meta: { className: cn("w-[160px] @min-[680px]:w-[212px]", open ? "@min-[980px]:w-auto" : "@min-[1140px]:w-auto") },
        cell: ({ row: { original: p } }) =>
          p.barcode ? (
            <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="num tracking-[0.01em]" translate="no">
                {p.barcode}
              </span>
              {p.duplicateBarcode ? <Tag tone="alert">겹침</Tag> : isStoreBarcode(p.barcode) && <Tag>가게용</Tag>}
            </span>
          ) : (
            <Tag tone="alert">바코드 없음</Tag>
          ),
      },
      ...(open
        ? []
        : [
            {
              id: "created",
              accessorKey: "createdAt",
              header: "등록일",
              meta: { className: "w-[136px] @min-[1140px]:w-[160px] @max-[680px]:hidden" },
              cell: ({ row }) => <span className="num whitespace-nowrap text-mut">{formatDay(todayKst(new Date(row.original.createdAt)))}</span>,
            } satisfies ColumnDef<ProductView>,
          ]),
    ],
    [open],
  );

  const sorting: SortingState = [{ id: params.sort, desc: params.dir === "desc" }];
  const categoryValue = params.uncategorized ? NONE : params.category || ALL;
  const knownCategories = categories.data ?? [];
  // 주소에 적힌 분류가 목록에 없어도(지금 상품이 없는 분류) 고르기에 보이게 한다.
  const categoryOptions = params.category && !knownCategories.includes(params.category) ? [params.category, ...knownCategories] : knownCategories;

  async function doExport() {
    if (exporting) return;
    const scope = q.trim();
    if (scope !== params.q) search(scope);
    setExporting(true);
    try {
      const [rows, { downloadBytes, writeSheet }, { PRODUCT_COLUMNS, PRODUCT_WIDTHS }] = await Promise.all([
        exportProducts({ q: scope, literal: params.literal && scope === params.q, category: params.category, uncategorized: params.uncategorized, dup: params.dup, nobc: params.nobc }),
        import("../../lib/xlsx"),
        import("./importFile"),
      ]);
      // 모든 칸이 글자 칸이라 바코드 13자리가 1.23E+12로 바뀌지 않고, 고쳐서 그대로 다시 올릴 수 있다.
      const body = rows.map((p) => [p.name, p.category, String(p.price), p.barcode ?? ""]);
      downloadBytes(writeSheet({ sheetName: "상품", header: PRODUCT_COLUMNS, rows: body, widths: PRODUCT_WIDTHS }), `상품_${todayKst()}.xlsx`);
    } catch (err) {
      toastError(err, "내보내지 못했어요. 잠시 뒤 다시 눌러 주세요.");
    } finally {
      setExporting(false);
    }
  }

  const goTo = (path: "import" | "print-barcodes") => void navigate({ pathname: `/products/${path}`, search: location.search }, { state: { from: location.search } satisfies PanelState });
  /** 보이는 결과를 물은 조건. 새로 찾는 동안에는 지금 조건(params)보다 앞의 것이다. */
  const asked = data?.asked ?? params;
  const filtered = asked.category !== "" || asked.uncategorized || asked.dup || asked.nobc;
  const plain = params.q === "" && params.category === "" && !params.uncategorized;
  const countText =
    data && plain && params.dup ? (
      <>
        겹친 상품 {formatCount(data.total)}개{!open && ` · 바코드 ${formatCount(data.duplicateBarcodeCodes)}개`}
      </>
    ) : data && plain && params.nobc ? (
      <>
        바코드 없는 상품 {formatCount(data.total)}개
      </>
    ) : undefined;

  let body;
  // 다시 찾다가 못 받았는데 앞의 답으로 "없어요"라고 하지 않는다.
  if (list.isError && !data?.total) {
    body = (
      <StateCard>
        <ErrorBox title="상품 목록을 불러오지 못했어요" onRetry={() => void list.refetch()} retrying={list.isFetching} />
      </StateCard>
    );
  } else if (data && data.total === 0) {
    body = (
      <StateCard busy={list.isFetching}>
        {asked.q ? (
          <EmptyState
            title={`‘${asked.q}’${particle(asked.q, "(으)로")} 찾은 상품이 없어요`}
            action={
              <span className="flex flex-wrap justify-center gap-2">
                {filtered && (
                  <Button size="sm" onClick={() => clearFilters(params.q)}>
                    필터 해제
                  </Button>
                )}
                <Button size="sm" icon="plus" onClick={() => openPanel("new")}>
                  상품 추가
                </Button>
              </span>
            }
          >
            {`${filtered ? "다른 낱말로 찾거나 필터를 해제해 보세요." : "다른 낱말로 찾아보세요."} \n바코드를 찍었다면 아직 없는 상품이에요.`}
          </EmptyState>
        ) : filtered ? (
          <EmptyState
            title="필터에 맞는 상품이 없어요"
            action={
              <Button size="sm" onClick={() => clearFilters()}>
                필터 해제
              </Button>
            }
          >
            분류 필터를 ‘모든 분류’로 돌리면 다시 보여요.
          </EmptyState>
        ) : (
          <EmptyState
            title="아직 상품이 없어요"
            action={
              <span className="flex flex-wrap justify-center gap-2">
                <Button size="sm" onClick={() => goTo("import")}>
                  엑셀 올리기
                </Button>
                <Button size="sm" variant="primary" icon="plus" onClick={() => openPanel("new")}>
                  상품 추가
                </Button>
              </span>
            }
          >
            엑셀로 목록을 올리거나 한 개씩 추가해요.
          </EmptyState>
        )}
      </StateCard>
    );
  } else {
    body = (
      <DataTable
        fill
        label="상품 목록"
        tableClass="table-fixed"
        savedList="products"
        stale={list.isError}
        closeGaps
        outdated={list.isPlaceholderData}
        unit="개"
        columns={columns}
        data={data?.products}
        getRowId={(p) => String(p.id)}
        loading={list.isPending}
        refreshing={list.isFetching && !list.isPending}
        pageSize={data?.pageSize ?? 50}
        pageResetKey={JSON.stringify([params.q, params.category, params.uncategorized, params.dup, params.nobc])}
        isSelected={open ? (p) => p.id === openId : undefined}
        onOpenRow={(p) => openPanel(String(p.id))}
        onMoveRow={
          openId === null
            ? undefined
            : (p) => {
                clearTimeout(follow.current);
                follow.current = setTimeout(() => openLatest.current(String(p.id), true), FOLLOW_MS);
              }
        }
        focusRowsRef={focusRows}
        compactPager={open}
        countText={countText}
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
            if (first) update({ sort: first.id as ProductSort, dir: first.desc ? "desc" : "asc" });
          },
        }}
      />
    );
  }

  return (
    <SplitView
      panel={
        target && (
          <ProductPanel
            target={target}
            manager={manager}
            takeFocus={!state.browsing}
            focusRef={panelFocus}
            onClose={closePanel}
            onOpen={(id) => openPanel(String(id))}
            onCreated={onCreated}
            onDeleted={onDeleted}
          />
        )
      }
    >
      <div className="flex flex-wrap items-center gap-3">
        <div data-grow className="relative min-w-0 flex-1 basis-56">
          <label htmlFor="product-q" className="sr-only">
            상품 찾기
          </label>
          <Icon name="search" className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-mut" />
          <input
            ref={searchRef}
            id="product-q"
            type="search"
            autoComplete="off"
            spellCheck={false}
            placeholder="상품 검색하기"
            aria-keyshortcuts="/"
            maxLength={60}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") {
                e.preventDefault();
                if (q.trim() !== params.q) search(q.trim());
                else if (!e.repeat) fresh.again();
                // 이어서 찍은 바코드가 앞의 것 뒤에 붙지 않게 골라 둔다.
                e.currentTarget.select();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                focusRows.current?.();
              }
            }}
            className={inputClass(false, "pr-11 pl-[41px] [&::-webkit-search-cancel-button]:hidden")}
          />
          {q && <IconButton icon="x" label="찾는 말 지우기" size="sm" onClick={clearSearch} className="absolute top-1/2 right-2 -translate-y-1/2" />}
        </div>
        <label htmlFor="product-category-filter" className="sr-only">
          분류 필터
        </label>
        <select
          id="product-category-filter"
          value={categoryValue}
          onChange={(e) => {
            const v = e.target.value;
            if (v === ALL) update({ category: "", uncategorized: false });
            else if (v === NONE) update({ category: "", uncategorized: true });
            else update({ category: v, uncategorized: false });
          }}
          className={selectClass("w-[200px] max-w-full max-[1199px]:w-40")}
        >
          <option value={ALL}>모든 분류</option>
          <option value={NONE}>분류 없음</option>
          {categoryOptions.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        {(dupCount > 0 || params.dup) && (
          <CleanToggle
            label="바코드 겹침"
            count={dupCount}
            on={params.dup}
            // 겹친 상품끼리 붙어 보이게 바코드순으로 바꾼다.
            onToggle={() => update(params.dup ? { dup: false, ...DEFAULT_PRODUCT_SORT } : { dup: true, nobc: false, sort: "barcode", dir: "asc" })}
          />
        )}
        {(nobcCount > 0 || params.nobc) && (
          <CleanToggle
            label="바코드 없음"
            count={nobcCount}
            on={params.nobc}
            onToggle={() => update(params.nobc ? { nobc: false, ...DEFAULT_PRODUCT_SORT } : { nobc: true, dup: false, sort: "created", dir: "asc" })}
          />
        )}
        {!open && (
          <div className="ml-2 flex flex-wrap items-center gap-3 max-[1199px]:ml-auto">
            <Button id={LIST_BUTTONS["print-barcodes"]} icon="print" onClick={() => goTo("print-barcodes")}>
              바코드 인쇄
            </Button>
            <Button id={LIST_BUTTONS.import} icon="ul" onClick={() => goTo("import")}>
              엑셀 올리기
            </Button>
            <Button icon="dl" pending={exporting} onClick={() => void doExport()}>
              내보내기
            </Button>
            <Button id={LIST_BUTTONS.new} variant="primary" icon="plus" onClick={() => openPanel("new")}>
              상품 추가
            </Button>
          </div>
        )}
      </div>
      {!open && params.dup && dupCount > 0 && (
        <Note tone="yellow">
          옛 데이터에서 바코드가 같은 상품들이에요. 바코드를 찍으면 어느 상품이 담길지 알 수 없으니, 같은 상품이면 하나를 지우고 다른 상품이면 바코드를 고쳐
          주세요.
        </Note>
      )}
      {!open && params.nobc && nobcCount > 0 && (
        <Note tone="yellow">
          옛 데이터에서 바코드가 없는 상품들이에요. 이제 바코드가 꼭 있어야 저장돼요. 열어서 바코드를 찍거나 ‘바코드 만들기’로 넣어 주세요. 창구에서 이름으로
          찾아 담는 건 그대로 돼요.
        </Note>
      )}
      <div ref={listRef} className="@container flex min-h-0 flex-1 flex-col">{body}</div>
    </SplitView>
  );
}

/** 옛 데이터 정리 단추(당근색). 정리할 것이 있을 때만 보이고, 켜면 짙은 갈색. */
function CleanToggle({ label, count, on, onToggle }: { label: string; count: number; on: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onToggle}
      className={cn(
        "inline-flex h-10.5 shrink-0 items-center gap-[7px] rounded-ctl px-4 text-[14.5px] font-bold whitespace-nowrap select-none",
        "transition-[background-color,color,transform] duration-150 ease-out-quick motion-safe:active:not-focus-visible:scale-[0.97]",
        on ? "bg-carrotink text-on" : "bg-carrot text-ink",
      )}
    >
      <Icon name="alert" />
      {label} <span className="num">{formatCount(count)}</span>
    </button>
  );
}
