import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { RecordBody } from "../features/provision/counterSync";
import { askChosung } from "../lib/chosung";
import type { CategoryPolicy, Violation } from "../lib/points";
import { api, limited } from "./client";
import { createProduct, type ProductInput } from "./products";

/** 가짜 데이터로만 시험한다. 실제 고객 정보는 서버에서만 온다. */
export interface CustomerHit {
  id: number;
  name: string;
  birth: string | null;
  gender: string | null;
  region1: string;
  phone: string | null;
}

export interface ProvisionStatus {
  customer: CustomerHit & { status: string; address: string; note: string };
  /** 가장 최근 방문일('YYYY-MM-DD'). 방문한 적이 없으면 null. */
  lastVisit: string | null;
  /** 이번 달 방문일('YYYY-MM-DD'). 없으면 null. */
  visitedThisMonth: string | null;
  lifeloveThisQuarter: boolean;
  quarter: string;
  lastProvision: { providedAt: string; total: number } | null;
}

export interface Product {
  id: number;
  name: string;
  category: string;
  price: number;
  barcode: string | null;
}

interface ProvisionItem {
  id: number;
  productId: number | null;
  name: string;
  category: string;
  price: number;
  quantity: number;
}

/** 이번 제공 비고의 최대 글자 수(서버 검사와 같다). */
export const PROVISION_NOTE_MAX = 200;

export interface Provision {
  id: number;
  customerId: number | null;
  customerName: string;
  total: number;
  providedAt: string;
  handledBy: string | null;
  lifelove: boolean;
  quarter: string | null;
  updatedAt: string | null;
  version: number;
  /** 이번 제공 비고(고객 비고와 따로). 없으면 빈 글자. */
  note: string;
  exchanges: number;
  items: ProvisionItem[];
}

export interface Confirm {
  /** 화면이 보여 주고 확인받은 분류 한도 초과 목록. 서버는 지금 경고와 같을 때만 넘어간다. */
  categoryLimits?: Violation[];
  lifeloveRepeat?: boolean;
}

export const provisionStatusKey = (id: number) => ["customers", id, "provision-status"] as const;
const exchangeableKey = (customerId: number) => ["provisions", "exchangeable", customerId] as const;

/** 한 번에 찾아 주는 고객 수(서버와 같다). 이만큼 나오면 더 있을 수 있다. */
export const CUSTOMER_SEARCH_MAX = 20;

/** 창구의 고객 찾기: 지원 중인 고객을 이름 앞부분으로(초성도 됨). */
export function useCustomerSearch(q: string) {
  return useQuery({
    queryKey: ["customers", "search", q],
    queryFn: () => api.get<{ customers: CustomerHit[] }>(`/api/customers/search?q=${encodeURIComponent(q)}`).then((r) => r.customers),
    enabled: q !== "",
    staleTime: 10_000,
    placeholderData: keepPreviousData,
  });
}

export function fetchProvisionStatus(id: number) {
  return api.get<ProvisionStatus>(`/api/customers/${id}/provision-status`);
}

export function useProvisionStatus(id: number | null) {
  return useQuery({
    queryKey: provisionStatusKey(id ?? 0),
    queryFn: () => fetchProvisionStatus(id!),
    enabled: id !== null,
    // 다른 자리에서 먼저 제공했을 수 있으니 자주 새로 본다.
    staleTime: 10_000,
  });
}

/** 상품 이름으로 서버에서 찾는다. 창구는 미리 받아 둔 목록(features/provision/catalog.ts)에서 바로 찾고, 그것을 아직 못 받았을 때만 쓴다. */
export function useProductSearch(q: string) {
  const term = q.trim();
  return useQuery({
    queryKey: ["products", "search", term],
    queryFn: () => {
      const s = new URLSearchParams({ q: term });
      askChosung(s, term);
      return api.get<{ products: Product[] }>(`/api/products/search?${s}`).then((r) => r.products);
    },
    enabled: term.length >= 1 && !/^\d+$/.test(term),
    placeholderData: keepPreviousData,
  });
}

/** 답을 기다리는 동안 기록과 고객 바꾸기가 막히므로 조금 일찍 끊는다. */
const LOOKUP_MS = 8_000;
export const lookupBarcode = (code: string): Promise<Product> => limited((signal) => api.get<{ product: Product }>(`/api/products/barcode/${encodeURIComponent(code)}`, signal), LOOKUP_MS).then((r) => r.product);

export function useCategories() {
  return useQuery({
    queryKey: ["products", "categories"],
    queryFn: () => api.get<{ categories: string[] }>("/api/products/categories").then((r) => r.categories),
  });
}

export function useCategoryPolicies() {
  return useQuery({
    queryKey: ["category-policies"],
    queryFn: () => api.get<{ policies: CategoryPolicy[] }>("/api/category-policies").then((r) => r.policies),
  });
}

export function useCreateProduct() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ProductInput) => createProduct(body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["products"] });
    },
  });
}

/** 창구의 제공 기록 하나를 보낸다. 화면을 옮겨도 끝까지 가게 훅이 아니라 함수다(recordVisitor.ts가 부른다). 오류는 다른 저장처럼 접속 상태를 다시 보게 한다. 답이 오지 않으면 끊고, 같은 번호로 다시 보내 확인한다. */
export function postProvision(qc: QueryClient, body: RecordBody): Promise<Provision> {
  return qc
    .getMutationCache()
    .build(qc, {
      networkMode: "always",
      mutationFn: () => limited((signal) => api.post<{ provision: Provision }>("/api/provisions", body, signal)).then((r) => r.provision),
      onSettled: () => {
        void qc.invalidateQueries({ queryKey: provisionStatusKey(body.customerId) });
        void qc.invalidateQueries({ queryKey: exchangeableKey(body.customerId) });
        void qc.invalidateQueries({ queryKey: ["stats"] });
      },
    })
    .execute(undefined);
}

export function useExchangeable(customerId: number | null) {
  return useQuery({
    queryKey: exchangeableKey(customerId ?? 0),
    queryFn: () =>
      api.get<{ provisions: Provision[]; days: number }>(`/api/provisions/exchangeable?customerId=${customerId}`),
    enabled: customerId !== null,
    staleTime: 10_000,
  });
}

type ExchangeItem = { productId: number; quantity: number } | { originalItemId: number; quantity: number };

export function useExchange() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: number; customerId: number; version: number; items: ExchangeItem[]; note: string; confirm: Confirm }) =>
      api
        .post<{ provision: Provision }>(`/api/provisions/${v.id}/exchange`, { version: v.version, items: v.items, note: v.note, confirm: v.confirm })
        .then((r) => r.provision),
    onSettled: (_d, _e, v) => {
      void qc.invalidateQueries({ queryKey: exchangeableKey(v.customerId) });
      // 교환으로 합계·분류가 바뀌면 제공 탭의 이번 달 현황도 바뀐다.
      void qc.invalidateQueries({ queryKey: provisionStatusKey(v.customerId) });
      void qc.invalidateQueries({ queryKey: ["stats"] });
    },
  });
}

/** 서버가 저장하는 모양으로 비고를 맞춘다: 줄바꿈·제어 글자는 빈칸, 앞뒤 빈칸은 지움. */
export function normalizeNote(s: string): string {
  return s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim();
}
