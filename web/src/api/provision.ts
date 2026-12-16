import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CategoryPolicy, Violation } from "../lib/points";
import { api } from "./client";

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
  customer: CustomerHit & { status: string; note: string };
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

export interface ProvisionItem {
  id: number;
  productId: number | null;
  name: string;
  category: string;
  price: number;
  quantity: number;
}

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
  exchanges: number;
  items: ProvisionItem[];
}

export interface Confirm {
  /** 화면이 보여 주고 확인받은 분류 한도 초과 목록. 서버는 지금 경고와 같을 때만 넘어간다. */
  categoryLimits?: Violation[];
  lifeloveRepeat?: boolean;
}

export const customerSearchKey = (q: string) => ["customers", "search", q] as const;
export const provisionStatusKey = (id: number) => ["customers", id, "provision-status"] as const;
export const exchangeableKey = (customerId: number) => ["provisions", "exchangeable", customerId] as const;

export function searchCustomers(q: string) {
  return api.get<{ customers: CustomerHit[] }>(`/api/customers/search?q=${encodeURIComponent(q)}`).then((r) => r.customers);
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

export function useProductSearch(q: string) {
  const term = q.trim();
  return useQuery({
    queryKey: ["products", "search", term],
    queryFn: () => api.get<{ products: Product[] }>(`/api/products/search?q=${encodeURIComponent(term)}`).then((r) => r.products),
    enabled: term.length >= 1 && !/^\d+$/.test(term),
    placeholderData: keepPreviousData,
  });
}

export function lookupBarcode(code: string) {
  return api.get<{ product: Product }>(`/api/products/barcode/${encodeURIComponent(code)}`).then((r) => r.product);
}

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
    mutationFn: (body: { name: string; category: string; price: number; barcode: string | null }) =>
      api.post<{ product: Product }>("/api/products", body).then((r) => r.product),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["products"] });
    },
  });
}

export function useCreateProvision() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: {
      requestId: string;
      customerId: number;
      items: { productId: number; quantity: number }[];
      lifelove: boolean;
      confirm: Confirm;
    }) => api.post<{ provision: Provision }>("/api/provisions", body).then((r) => r.provision),
    onSettled: (_d, _e, vars) => {
      void qc.invalidateQueries({ queryKey: provisionStatusKey(vars.customerId) });
      void qc.invalidateQueries({ queryKey: exchangeableKey(vars.customerId) });
      void qc.invalidateQueries({ queryKey: ["stats"] });
    },
  });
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

export type ExchangeItem = { productId: number; quantity: number } | { originalItemId: number; quantity: number };

export function useExchange() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: number; customerId: number; version: number; items: ExchangeItem[]; confirm: Confirm }) =>
      api
        .post<{ provision: Provision }>(`/api/provisions/${v.id}/exchange`, { version: v.version, items: v.items, confirm: v.confirm })
        .then((r) => r.provision),
    onSettled: (_d, _e, v) => {
      void qc.invalidateQueries({ queryKey: exchangeableKey(v.customerId) });
      // 교환으로 합계·분류가 바뀌면 제공 탭의 이번 달 현황도 바뀐다.
      void qc.invalidateQueries({ queryKey: provisionStatusKey(v.customerId) });
      void qc.invalidateQueries({ queryKey: ["stats"] });
    },
  });
}
