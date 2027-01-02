import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { askChosung } from "../lib/chosung";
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

/** 목록의 한 줄. 담당자에게는 status·userType·category가 오지 않는다(고객 하나를 열면 온다). */
export type CustomerView = Omit<CustomerFields, "status" | "userType" | "category"> &
  Partial<Pick<CustomerFields, "status" | "userType" | "category">> & {
    id: number;
    lastVisit: string | null;
  };

export type CustomerDetail = CustomerFields & { id: number; lastVisit: string | null; version: string };

export type SortKey = "name" | "birth" | "region1" | "lastVisit";

export interface ListParams {
  q: string;
  /** 초성으로는 찾지 않는다: 전체 찾기의 '더 보기'로 연 목록(거기 적힌 수와 같게, #104). */
  literal?: boolean;
  /** "" = 모든 상태(책임자만). 담당자는 서버가 지원으로 고정한다. */
  status: CustomerStatus | "";
  sort: SortKey;
  dir: "asc" | "desc";
  page: number;
  /** 맨 앞에 둘 고객(방금 여러 명을 추가한 뒤, #38). */
  first?: readonly number[];
}

export interface CustomerPage {
  customers: CustomerView[];
  total: number;
  page: number;
  pageSize: number;
}

/** asked: 이 결과를 물은 조건. 새로 찾는 동안 앞 결과를 둘 때 "‘박가’로 찾은 …" 같은 글이 앞서 바뀌지 않게. */
export type CustomerList = CustomerPage & { asked: ListParams };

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

/** 올리는 화면과 승인 화면이 같은 말로 적는다. */
export const IMPORT_MODE_TITLE: Record<ImportMode, string> = {
  file: "파일의 상태를 따르기",
  "all-support": "모두 지원으로",
  "all-support-stop-others": "모두 지원으로, 명단에 없는 지원 고객은 중단",
};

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
    /** 있던 고객이면 바뀌는 칸의 지금 값. */
    before?: Partial<CustomerFields>;
    errors: string[];
    warnings: string[];
  }[];
  stop: { id: number; name: string; birth: string | null }[];
}

export type Applied<T> = { kind: "done"; value: T } | { kind: "requested"; approvalId: number };

const listQuery = (p: Partial<ListParams>) => {
  const s = new URLSearchParams();
  if (p.q) s.set("q", p.q);
  if (p.q && !p.literal) askChosung(s, p.q);
  if (p.status) s.set("status", p.status);
  // 기본값(이름 오름차순)은 빼서 주소를 짧게.
  if (p.sort && p.sort !== "name") s.set("sort", p.sort);
  if (p.dir && p.dir !== "asc") s.set("dir", p.dir);
  if (p.page && p.page > 1) s.set("page", String(p.page));
  if (p.first?.length) s.set("first", p.first.join(","));
  const qs = s.toString();
  return qs ? `?${qs}` : "";
};

export const customersKey = ["customers"] as const;
const customerListKey = (p: ListParams) => ["customers", "list", p] as const;
export const customerKey = (id: number) => ["customers", id, "detail"] as const;

export function useCustomerList(p: ListParams) {
  return useQuery({
    queryKey: customerListKey(p),
    queryFn: () => api.get<CustomerPage>(`/api/customers${listQuery(p)}`).then((r): CustomerList => ({ ...r, asked: p })),
    placeholderData: keepPreviousData,
  });
}

export function useCustomer(id: number | null) {
  return useQuery({
    queryKey: customerKey(id ?? 0),
    queryFn: () => api.get<{ customer: CustomerDetail }>(`/api/customers/${id}`).then((r) => r.customer),
    enabled: id !== null,
    // 고객 정보 판을 열 때마다 새로 받는다. 다른 자리에서 고쳤을 수 있다.
    staleTime: 0,
  });
}

/** 202는 담당자의 승인 요청. */
type Maybe202<T> = T | { approval: { id: number } };
function applied<T extends object>(r: Maybe202<T>): Applied<T> {
  if ("approval" in r) return { kind: "requested", approvalId: r.approval.id };
  return { kind: "done", value: r };
}

export async function createCustomer(customer: CustomerFields, allowDuplicate = false) {
  const r = await api.post<Maybe202<{ customer: { id: number } }>>("/api/customers", { customer, allowDuplicate });
  return applied(r);
}

/** 이름·생년월일이 같은, 이미 있는 고객(저장 전 점검, #38). */
export interface SameCustomer {
  id: number;
  region1: string;
  lastVisit: string | null;
}

/**
 * 이어서 적은 고객들을 있는 고객과 견준다(담당자는 지원 고객만). 줄을 고치거나 빼면 다시 묻고, 답이 올 때까지 앞의 답을 둔다.
 * asked는 그 답을 물은 줄들(지금 줄과 다를 수 있다).
 */
export function useCustomersCheck(rows: { name: string; birth: string }[], enabled: boolean) {
  return useQuery({
    queryKey: ["customers", "batch-check", rows],
    queryFn: () => api.post<{ rows: { same: SameCustomer[] }[] }>("/api/customers/batch/check", { customers: rows }).then((r) => ({ asked: rows, rows: r.rows })),
    enabled: enabled && rows.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 0,
    gcTime: 0,
  });
}

/**
 * 여러 명을 한 번에 추가한다(담당자는 한 명씩 승인 요청). 하나라도 막히면(BATCH_BLOCKED) 아무것도 저장되지 않는다.
 * seen은 줄마다 점검에서 이미 본 같은 고객. 그사이 더 생겼으면 서버가 막는다.
 */
export async function createCustomers(requestId: string, customers: CustomerFields[], seen: number[][]) {
  const r = await api.post<{ ids: number[] } | { approvals: number[] }>("/api/customers/batch", { requestId, customers, seen });
  return "approvals" in r ? { requested: true, ids: r.approvals } : { requested: false, ids: r.ids };
}

/** noteSaved: 담당자의 비고는 승인 없이 바로 저장된다. 다른 칸도 고쳤으면 승인 요청(kind "requested")과 함께 온다. */
export async function updateCustomer(id: number, version: string, customer: CustomerFields, fields: (keyof CustomerFields)[], allowDuplicate = false) {
  const r = await api.patch<Maybe202<{ customer: { id: number } }> & { noteSaved?: boolean }>(`/api/customers/${id}`, { version, customer, fields, allowDuplicate });
  return { ...applied(r), noteSaved: r.noteSaved === true };
}

export async function deleteCustomer(id: number, version: string) {
  const r = await api.post<Maybe202<{ deleted: number }>>(`/api/customers/${id}/delete`, { version });
  return applied(r);
}

export function previewImport(rows: ImportRow[], mode: ImportMode) {
  return api.post<ImportPreview>("/api/customers/import/preview", { rows, mode });
}

export async function commitImport(rows: ImportRow[], mode: ImportMode, expected: ImportSummary, fileName?: string) {
  const r = await api.post<Maybe202<{ result: { created: number; updated: number; stopped: number } }>>("/api/customers/import", {
    rows,
    mode,
    expected,
    fileName,
  });
  return applied(r);
}

export function exportCustomers(p: Pick<ListParams, "q" | "literal" | "status">) {
  return api.get<{ customers: CustomerView[] }>(`/api/customers/export${listQuery(p)}`).then((r) => r.customers);
}
