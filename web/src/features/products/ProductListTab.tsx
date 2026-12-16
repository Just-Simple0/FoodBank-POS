import type { ColumnDef, SortingState } from "@tanstack/react-table";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { DEFAULT_PRODUCT_SORT, exportProducts, useProductList, type ProductListParams, type ProductSort, type ProductView } from "../../api/products";
import { useCategories } from "../../api/provision";
import { Button } from "../../components/Button";
import { DataTable } from "../../components/DataTable";
import { Tag } from "../../components/Tag";
import { toastError } from "../../components/toast";
import { cn } from "../../lib/cn";
import { formatCount, formatDay, todayKst } from "../../lib/format";
import { formatPoints } from "../../lib/points";
import { inputClass } from "../provision/Field";
import { ProductEditor, type ProductTarget } from "./ProductEditor";
import { ProductImportDialog } from "./ProductImportDialog";

const SORTS: ProductSort[] = ["name", "category", "price", "barcode", "created"];
/** 분류 고르기에서 '분류 없음'을 뜻하는 값(분류 이름은 비어 있을 수 없어 겹치지 않는다). */
const NONE = "";
const ALL = "*";

/** 주소의 검색 조건을 읽는다. 잘못된 값은 기본값으로. */
function readParams(sp: URLSearchParams): ProductListParams {
  const sort = sp.get("sort") as ProductSort | null;
  const page = Number(sp.get("page"));
  const validSort = sort !== null && SORTS.includes(sort);
  return {
    q: sp.get("q") ?? "",
    category: sp.get("category") ?? "",
    uncategorized: sp.get("uncategorized") === "1",
    dup: sp.get("dup") === "1",
    sort: validSort ? sort : DEFAULT_PRODUCT_SORT.sort,
    dir: validSort ? (sp.get("dir") === "asc" ? "asc" : "desc") : DEFAULT_PRODUCT_SORT.dir,
    page: Number.isInteger(page) && page > 1 ? page : 1,
  };
}

export function ProductListTab({ manager }: { manager: boolean }) {
  const [sp, setSp] = useSearchParams();
  const params = readParams(sp);
  const list = useProductList(params);
  const categories = useCategories();
  const [editor, setEditor] = useState<ProductTarget | null>(null);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);

  const update = (patch: Partial<ProductListParams>) => {
    const next = { ...params, page: 1, ...patch };
    const s = new URLSearchParams();
    if (next.q) s.set("q", next.q);
    if (next.uncategorized) s.set("uncategorized", "1");
    else if (next.category) s.set("category", next.category);
    if (next.dup) s.set("dup", "1");
    if (next.sort !== DEFAULT_PRODUCT_SORT.sort || next.dir !== DEFAULT_PRODUCT_SORT.dir) {
      s.set("sort", next.sort);
      s.set("dir", next.dir);
    }
    if (next.page > 1) s.set("page", String(next.page));
    setSp(s, { replace: true });
  };
  const latestUpdate = useRef(update);
  useEffect(() => {
    latestUpdate.current = update;
  });

  // 검색어는 잠깐 멈췄을 때 주소에 반영한다.
  const [q, setQ] = useState(params.q);
  const lastUrlQ = useRef(params.q);
  useEffect(() => {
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

  // 겹침만 보다가 다 정리했으면 거르기를 푼다.
  useEffect(() => {
    if (data && params.dup && data.duplicateBarcodes === 0) update({ dup: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, params.dup]);

  const columns = useMemo<ColumnDef<ProductView>[]>(
    () => [
      {
        id: "name",
        accessorKey: "name",
        header: "상품 이름",
        cell: ({ row }) => (
          <button
            type="button"
            onClick={() => setEditor({ kind: "edit", id: row.original.id })}
            title={row.original.name}
            className="max-w-72 truncate text-left font-semibold text-ink underline-offset-4 hover:text-leaf hover:underline"
          >
            {row.original.name}
          </button>
        ),
      },
      {
        id: "category",
        accessorKey: "category",
        header: "분류",
        cell: ({ row }) =>
          row.original.category ? <span className="block max-w-40 truncate" title={row.original.category}>
              {row.original.category}
            </span> : <span className="text-ink-faint">없음</span>,
      },
      {
        id: "price",
        accessorKey: "price",
        header: "점수",
        meta: { align: "right" },
        cell: ({ row }) => <span className="num">{formatPoints(row.original.price)}</span>,
      },
      {
        id: "barcode",
        accessorKey: "barcode",
        header: "바코드",
        cell: ({ row }) => (
          <span className="inline-flex items-center gap-2 whitespace-nowrap">
            <span className="num" translate="no">
              {row.original.barcode ?? <span className="text-ink-faint">없음</span>}
            </span>
            {row.original.duplicateBarcode && <Tag tone="grain">겹침</Tag>}
          </span>
        ),
      },
      {
        id: "created",
        accessorKey: "createdAt",
        header: "등록일",
        meta: { align: "right", className: "max-md:hidden" },
        sortDescFirst: true,
        cell: ({ row }) => <span className="num whitespace-nowrap">{formatDay(todayKst(new Date(row.original.createdAt)))}</span>,
      },
    ],
    [],
  );

  function clearFilters() {
    setQ("");
    lastUrlQ.current = "";
    update({ q: "", category: "", uncategorized: false, dup: false });
    document.getElementById("product-q")?.focus();
  }

  const sorting: SortingState = [{ id: params.sort, desc: params.dir === "desc" }];
  const categoryValue = params.uncategorized ? NONE : params.category || ALL;
  const knownCategories = categories.data ?? [];
  // 주소에 적힌 분류가 목록에 없어도(지금 상품이 없는 분류) 고르기에 보이게 한다.
  const categoryOptions = params.category && !knownCategories.includes(params.category) ? [params.category, ...knownCategories] : knownCategories;

  async function doExport() {
    if (exporting) return;
    const scope = q.trim();
    if (scope !== params.q) {
      lastUrlQ.current = scope;
      latestUpdate.current({ q: scope });
    }
    setExporting(true);
    try {
      const [rows, { downloadBytes, writeSheet }, { PRODUCT_COLUMNS, PRODUCT_WIDTHS }] = await Promise.all([
        exportProducts({ q: scope, category: params.category, uncategorized: params.uncategorized, dup: params.dup }),
        import("../../lib/xlsx"),
        import("./importFile"),
      ]);
      // 모든 칸이 글자 칸이라 바코드 13자리가 1.23E+12로 바뀌지 않고, 고쳐서 그대로 다시 올릴 수 있다.
      const body = rows.map((p) => [p.name, p.category, String(p.price), p.barcode ?? ""]);
      downloadBytes(writeSheet({ sheetName: "상품", header: PRODUCT_COLUMNS, rows: body, widths: PRODUCT_WIDTHS }), `상품_${todayKst()}.xlsx`);
    } catch (err) {
      toastError(err, "내보내지 못했어요. 잠시 뒤 다시 시도하세요.");
    } finally {
      setExporting(false);
    }
  }

  const filtered = params.q !== "" || params.category !== "" || params.uncategorized || params.dup;
  const dupCount = data?.duplicateBarcodes ?? 0;
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative min-w-0 flex-1 basis-72">
          <label htmlFor="product-q" className="sr-only">
            상품 찾기
          </label>
          <input
            id="product-q"
            type="search"
            autoComplete="off"
            spellCheck={false}
            placeholder="상품 이름, 분류, 바코드…"
            maxLength={60}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className={inputClass(false, "h-11 text-base")}
          />
        </div>
        <label htmlFor="product-category-filter" className="sr-only">
          분류로 거르기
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
          className={inputClass(false, "h-11 w-auto min-w-36 max-w-56 bg-paper pr-8 text-base")}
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
          <button
            type="button"
            aria-pressed={params.dup}
            // 겹친 상품끼리 붙어 보이게 바코드순으로 바꾼다.
            onClick={() => update(params.dup ? { dup: false } : { dup: true, sort: "barcode", dir: "asc" })}
            className={cn(
              "h-11 rounded-ctl border px-3.5 text-[15px] font-semibold transition-[background-color,border-color,color] duration-150 ease-out",
              params.dup ? "border-grain-ink/40 bg-grain text-grain-ink" : "border-line bg-paper text-ink-soft hover:border-ink-faint hover:text-ink",
            )}
          >
            바코드 겹침 <span className="num">{formatCount(dupCount)}</span>
          </button>
        )}
        <div className="ml-auto flex flex-wrap gap-2">
          <Button onClick={() => setImporting(true)}>엑셀 올리기</Button>
          <Button pending={exporting} onClick={() => void doExport()}>
            내보내기
          </Button>
          <Button variant="primary" onClick={() => setEditor({ kind: "new" })}>
            상품 추가
          </Button>
        </div>
      </div>
      {params.dup && (
        <p className="mb-3 rounded-ctl bg-grain px-3 py-2 text-sm text-grain-ink">
          옛 데이터에서 바코드가 같은 상품들이에요. 바코드를 찍으면 어느 상품이 담길지 알 수 없으니, 같은 상품이면 하나를 지우고 다른 상품이면 바코드를 고쳐
          주세요.
        </p>
      )}

      {list.isError ? (
        <div role="alert" className="rounded-panel border border-line bg-paper px-6 py-10 text-center">
          <p className="font-semibold">상품 목록을 불러오지 못했어요.</p>
          <Button className="mt-4" onClick={() => void list.refetch()}>
            다시 불러오기
          </Button>
        </div>
      ) : (
        <DataTable
          label="상품 목록"
          columns={columns}
          data={data?.products}
          getRowId={(p) => String(p.id)}
          loading={list.isPending}
          refreshing={list.isFetching && !list.isPending}
          pageSize={data?.pageSize ?? 50}
          empty={
            filtered ? (
              <span>
                {params.q ? "찾는 상품이 없어요. 다른 낱말로 찾거나 거르기를 풀어 보세요." : "거른 조건에 맞는 상품이 없어요."}{" "}
                <button type="button" className="font-semibold text-leaf underline underline-offset-4" onClick={clearFilters}>
                  거르기 풀기
                </button>
              </span>
            ) : (
              <span>
                아직 상품이 없어요.{" "}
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
              if (!first) update(DEFAULT_PRODUCT_SORT);
              else update({ sort: first.id as ProductSort, dir: first.desc ? "desc" : "asc" });
            },
          }}
        />
      )}

      <ProductEditor target={editor} manager={manager} onClose={() => setEditor(null)} onOpen={(id) => setEditor({ kind: "edit", id })} />
      <ProductImportDialog open={importing} onOpenChange={setImporting} />
    </>
  );
}
