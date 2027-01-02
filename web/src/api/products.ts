import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { CategoryPolicy } from "../lib/points";
import { askChosung } from "../lib/chosung";
import { api } from "./client";
import type { Product } from "./provision";

export type { Product };

/** 가짜 데이터로만 시험한다. */
export interface ProductView extends Product {
  createdAt: string;
  version: string;
  /** 다른 상품과 바코드가 겹친다(옛 데이터). */
  duplicateBarcode: boolean;
}

export type ProductSort = "name" | "category" | "price" | "barcode" | "created";

export interface ProductListParams {
  q: string;
  /** 초성으로는 찾지 않는다: 전체 찾기의 '더 보기'로 연 목록(거기 적힌 수와 같게, #104). */
  literal?: boolean;
  /** 빈 값은 모든 분류. */
  category: string;
  /** 분류가 빈 상품만. category보다 먼저. */
  uncategorized: boolean;
  /** 바코드가 겹치는 상품만. */
  dup: boolean;
  /** 바코드가 없는 상품만(옛 데이터). */
  nobc: boolean;
  sort: ProductSort;
  dir: "asc" | "desc";
  page: number;
  /** 이 상품들을 맨 앞에(방금 추가한 것). */
  first?: readonly number[];
}

/** 처음 순서: 이름 ㄱㄴㄷ순(서버의 기본과 같음). */
export const DEFAULT_PRODUCT_SORT: Pick<ProductListParams, "sort" | "dir"> = { sort: "name", dir: "asc" };

export interface ProductPage {
  products: ProductView[];
  total: number;
  page: number;
  pageSize: number;
  /** 바코드가 겹치는 상품 수(전체). */
  duplicateBarcodes: number;
  /** 겹친 바코드 수(전체). 상품 둘이 한 바코드를 쓰면 1. */
  duplicateBarcodeCodes: number;
  /** 바코드가 없는 상품 수(전체). */
  missingBarcodes: number;
}

export interface ProductInput {
  name: string;
  category: string;
  price: number;
  barcode: string | null;
}

/** asked: 이 결과를 물은 조건. 새로 찾는 동안 앞 결과를 둘 때 "‘라면’으로 찾은 …" 같은 글이 앞서 바뀌지 않게. */
export type ProductList = ProductPage & { asked: ProductListParams };

/** 엑셀 한 줄. 글자 그대로 보내고 서버가 정리한다. category가 null이면 파일에 분류 칸이 없는 것(있던 분류를 둔다). */
export interface ProductImportRow {
  row: number;
  name: string;
  category: string | null;
  price: string;
  barcode: string;
  broken: string[];
}

export interface ProductImportSummary {
  total: number;
  new: number;
  update: number;
  same: number;
  error: number;
  digest: string;
}

export interface ProductImportPreview {
  summary: ProductImportSummary;
  rows: {
    row: number;
    action: "new" | "update" | "same" | "error";
    productId?: number;
    values: Partial<ProductInput>;
    /** 있던 상품의 지금 이름과 바뀌는 칸의 지금 값. */
    before?: Partial<ProductInput>;
    errors: string[];
  }[];
}

/** 한 번에 줄 수 있는 개수의 규칙. null이면 한도 없음. */
export type PolicyRule = Omit<CategoryPolicy, "category">;

export interface PolicyBoard {
  version: string;
  categories: { category: string; products: number; policy: PolicyRule | null }[];
}

function filterQuery(p: Partial<ProductListParams>, s = new URLSearchParams()) {
  if (p.q) s.set("q", p.q);
  if (p.q && !p.literal) askChosung(s, p.q);
  if (p.uncategorized) s.set("uncategorized", "1");
  else if (p.category) s.set("category", p.category);
  if (p.dup) s.set("dup", "1");
  if (p.nobc) s.set("nobc", "1");
  return s;
}

function listQuery(p: ProductListParams) {
  const s = filterQuery(p);
  if (p.sort !== DEFAULT_PRODUCT_SORT.sort || p.dir !== DEFAULT_PRODUCT_SORT.dir) {
    s.set("sort", p.sort);
    s.set("dir", p.dir);
  }
  if (p.first?.length) s.set("first", p.first.join(","));
  if (p.page > 1) s.set("page", String(p.page));
  const qs = s.toString();
  return qs ? `?${qs}` : "";
}

/** 엑셀 올리기 한 번에 받는 줄 수(서버 MAX_PRODUCT_IMPORT_ROWS와 같음). */
export const MAX_PRODUCT_IMPORT_ROWS = 5000;

/** 상품이 바뀌면 이 아래를 모두 새로 받는다(제공 화면의 찾기·분류 목록 포함). */
export const productsKey = ["products"] as const;
export const policiesKey = ["category-policies"] as const;
export const productListKey = (p: ProductListParams) => ["products", "list", p] as const;
export const productKey = (id: number) => ["products", "detail", id] as const;
export const policyBoardKey = ["category-policies", "board"] as const;

export function useProductList(p: ProductListParams) {
  return useQuery({
    queryKey: productListKey(p),
    queryFn: () => api.get<ProductPage>(`/api/products${listQuery(p)}`).then((r): ProductList => ({ ...r, asked: p })),
    placeholderData: keepPreviousData,
  });
}

export function useProduct(id: number | null) {
  return useQuery({
    queryKey: productKey(id ?? 0),
    queryFn: () => api.get<{ product: ProductView }>(`/api/products/${id}`).then((r) => r.product),
    enabled: id !== null,
    // 고치기 창을 열 때마다 새로 받는다. 다른 자리에서 고쳤을 수 있다.
    staleTime: 0,
  });
}

export function createProduct(product: ProductInput) {
  return api.post<{ product: Product }>("/api/products", product).then((r) => r.product);
}

/** 저장 전 점검(#38)에서 줄마다 견준 결과. */
export interface ProductCheck {
  /** 이 바코드를 쓰는 상품. */
  barcodeOwner: Product | null;
  /** 이름이 같은 상품. */
  sameName: Product | null;
}

/**
 * 이어서 적은 상품들을 등록된 상품과 견준다. 줄을 고치거나 빼면 다시 묻고, 답이 올 때까지 앞의 답을 둔다.
 * asked는 그 답을 물은 줄들(지금 줄과 다를 수 있다).
 */
export function useProductsCheck(rows: { name: string; barcode: string }[], enabled: boolean) {
  return useQuery({
    queryKey: ["products", "batch-check", rows],
    queryFn: () => api.post<{ rows: ProductCheck[] }>("/api/products/batch/check", { products: rows }).then((r) => ({ asked: rows, rows: r.rows })),
    enabled: enabled && rows.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 0,
    gcTime: 0,
  });
}

/** 여러 개를 한 번에 추가한다. 하나라도 막히면(BATCH_BLOCKED) 아무것도 들어가지 않는다. 새 상품 번호를 보낸 순서대로 돌려준다. */
export function createProducts(requestId: string, products: ProductInput[]) {
  return api.post<{ ids: number[] }>("/api/products/batch", { requestId, products }).then((r) => r.ids);
}

export function updateProduct(id: number, version: string, product: ProductInput) {
  return api.patch<{ product: Product; version: string }>(`/api/products/${id}`, { version, product });
}

/** 가게용 바코드 번호 하나(2로 시작하는 EAN-13). 저장해야 상품에 붙는다. */
export function makeStoreBarcode() {
  return api.post<{ barcode: string }>("/api/products/store-barcode").then((r) => r.barcode);
}

/** 가게용 바코드가 붙은 상품(바코드 인쇄 화면). duplicates는 다른 상품과 번호가 겹쳐 뺀 상품 수. */
export function useStoreBarcodes() {
  return useQuery({
    queryKey: ["products", "store-barcodes"],
    queryFn: () => api.get<{ products: Product[]; duplicates: number }>("/api/products/store-barcodes"),
  });
}

/** 책임자는 바로 지우고(done), 담당자는 승인 요청이 된다(requested, 202). */
export async function deleteProduct(id: number, version: string): Promise<{ kind: "done" } | { kind: "requested"; approvalId: number }> {
  const r = await api.post<{ deleted: number } | { approval: { id: number } }>(`/api/products/${id}/delete`, { version });
  return "approval" in r ? { kind: "requested", approvalId: r.approval.id } : { kind: "done" };
}

export function exportProducts(p: Pick<ProductListParams, "q" | "literal" | "category" | "uncategorized" | "dup" | "nobc">) {
  const qs = filterQuery(p).toString();
  return api.get<{ products: Product[] }>(`/api/products/export${qs ? `?${qs}` : ""}`).then((r) => r.products);
}

export function previewProductImport(rows: ProductImportRow[]) {
  return api.post<ProductImportPreview>("/api/products/import/preview", { rows });
}

export function commitProductImport(rows: ProductImportRow[], expected: ProductImportSummary) {
  return api.post<{ result: { created: number; updated: number } }>("/api/products/import", { rows, expected }).then((r) => r.result);
}

export function usePolicyBoard() {
  return useQuery({
    queryKey: policyBoardKey,
    queryFn: () => api.get<PolicyBoard>("/api/category-policies/board"),
    // 저장하지 않은 편집 중에 창으로 돌아와도 판이 바뀌어 덮이지 않게, 저절로 다시 받지 않는다.
    refetchOnWindowFocus: false,
  });
}

export function savePolicies(version: string, policies: CategoryPolicy[]) {
  return api.put<PolicyBoard>("/api/category-policies", { version, policies });
}

/** 분류를 하나로 합치거나(from이 둘 이상) 이름을 바꾼다(하나). 책임자만. from의 상품 수는 화면이 본 수다. */
export function mergeCategories(body: { version: string; from: { category: string; products: number }[]; to: string; policy: PolicyRule | null }) {
  return api.post<PolicyBoard>("/api/category-policies/merge", body);
}
