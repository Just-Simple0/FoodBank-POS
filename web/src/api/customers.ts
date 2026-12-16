import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api } from "./client";

/** 가짜 데이터로만 시험한다. 실제 고객 정보는 서버에서만 온다. */
export const STATUSES = ["지원", "중단", "제외", "사망"] as const;
export type CustomerStatus = (typeof STATUSES)[number];

export interface CustomerFields {
  name: string;
  /** 'YYYY-MM-DD'. 옛 데이터에는 없을 수 있다. */
  birth: string | null;
  gender: "남" | "여" | null;
  status: CustomerStatus;
  region1: string;
  address: string;
  phonePrimary: string | null;
  phoneSecondary: string | null;
  userType: string;
  category: string;
  note: string;
}

/** 사무직에게는 status·userType·category가 오지 않는다. */
export type CustomerView = Omit<CustomerFields, "status" | "userType" | "category"> &
  Partial<Pick<CustomerFields, "status" | "userType" | "category">> & {
    id: number;
    lastVisit: string | null;
  };

export type CustomerDetail = CustomerView & { version: string };

export type SortKey = "name" | "birth" | "region1" | "lastVisit";

export interface ListParams {
  q: string;
  /** "" = 모든 상태(관리직만). 사무직은 서버가 지원으로 고정한다. */
  status: CustomerStatus | "";
  sort: SortKey;
  dir: "asc" | "desc";
  page: number;
}

export interface CustomerPage {
  customers: CustomerView[];
  total: number;
  page: number;
  pageSize: number;
}

/** 엑셀 한 줄. 모두 글자 그대로 보내고 서버가 정리한다. 주민번호는 보내지 않는다. */
export interface ImportRow {
  row: number;
  name: string;
  birth: string;
  gender: string;
  status: string;
  region1: string;
  address: string;
  mobile: string;
  tel: string;
  /** 대표·보조 칸이 나뉜 명단(이 앱의 양식·내보낸 파일)의 대표·보조 전화. */
  phone1: string;
  phone2: string;
  userType: string;
  category: string;
  note: string;
  /** 엑셀 오류 값이 들어 있던 칸 이름. 서버가 그 줄을 오류로 둔다. */
  broken: string[];
}

export const IMPORT_MODES = ["file", "all-support", "all-support-stop-others"] as const;
export type ImportMode = (typeof IMPORT_MODES)[number];

export interface ImportSummary {
  total: number;
  new: number;
  update: number;
  same: number;
  error: number;
  stop: number;
  /** 대상 전체를 줄인 값. 반영할 때 그대로 돌려보낸다. */
  digest: string;
}

export interface ImportPreview {
  summary: ImportSummary;
  rows: {
    row: number;
    action: "new" | "update" | "same" | "error";
    customerId?: number;
    values: Partial<CustomerFields>;
    errors: string[];
    warnings: string[];
  }[];
  stop: { id: number; name: string; birth: string | null }[];
}

export type Applied<T> = { kind: "done"; value: T } | { kind: "requested"; approvalId: number };

const listQuery = (p: Partial<ListParams>) => {
  const s = new URLSearchParams();
  if (p.q) s.set("q", p.q);
  if (p.status) s.set("status", p.status);
  // 기본값(이름 오름차순)은 빼서 주소를 짧게.
  if (p.sort && p.sort !== "name") s.set("sort", p.sort);
  if (p.dir && p.dir !== "asc") s.set("dir", p.dir);
  if (p.page && p.page > 1) s.set("page", String(p.page));
  const qs = s.toString();
  return qs ? `?${qs}` : "";
};

export const customersKey = ["customers"] as const;
export const customerListKey = (p: ListParams) => ["customers", "list", p] as const;
export const customerKey = (id: number) => ["customers", id, "detail"] as const;

export function useCustomerList(p: ListParams) {
  return useQuery({
    queryKey: customerListKey(p),
    queryFn: () => api.get<CustomerPage>(`/api/customers${listQuery(p)}`),
    placeholderData: keepPreviousData,
  });
}

export function useCustomer(id: number | null) {
  return useQuery({
    queryKey: customerKey(id ?? 0),
    queryFn: () => api.get<{ customer: CustomerDetail }>(`/api/customers/${id}`).then((r) => r.customer),
    enabled: id !== null,
    // 고치기 창을 열 때마다 새로 받는다. 다른 자리에서 고쳤을 수 있다.
    staleTime: 0,
  });
}

/** 202는 사무직의 승인 요청. */
type Maybe202<T> = T | { approval: { id: number } };
function applied<T extends object>(r: Maybe202<T>): Applied<T> {
  if ("approval" in r) return { kind: "requested", approvalId: r.approval.id };
  return { kind: "done", value: r };
}

export async function createCustomer(customer: CustomerFields, allowDuplicate = false) {
  const r = await api.post<Maybe202<{ customer: { id: number } }>>("/api/customers", { customer, allowDuplicate });
  return applied(r);
}

export async function updateCustomer(id: number, version: string, customer: CustomerFields, allowDuplicate = false) {
  const r = await api.patch<Maybe202<{ customer: { id: number } }>>(`/api/customers/${id}`, { version, customer, allowDuplicate });
  return applied(r);
}

export async function deleteCustomer(id: number, version: string) {
  const r = await api.post<Maybe202<{ deleted: number }>>(`/api/customers/${id}/delete`, { version });
  return applied(r);
}

export function previewImport(rows: ImportRow[], mode: ImportMode) {
  return api.post<ImportPreview>("/api/customers/import/preview", { rows, mode });
}

export async function commitImport(rows: ImportRow[], mode: ImportMode, expected: ImportSummary) {
  const r = await api.post<Maybe202<{ result: { created: number; updated: number; stopped: number } }>>("/api/customers/import", {
    rows,
    mode,
    expected,
  });
  return applied(r);
}

export function exportCustomers(p: Pick<ListParams, "q" | "status">) {
  return api.get<{ customers: CustomerView[] }>(`/api/customers/export${listQuery(p)}`).then((r) => r.customers);
}
