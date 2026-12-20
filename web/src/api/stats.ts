import { keepPreviousData, useQuery, type QueryClient } from "@tanstack/react-query";
import { api, ApiError } from "./client";
import type { Applied } from "./customers";

/** 통계(6단계). 가짜 데이터로만 시험한다. */

export interface Overview {
  refDay: string;
  prevDay: string;
  /** 공휴일을 받지 못해 주말·근로자의 날만 뺐을 때. */
  holidaysUnknown: boolean;
  daily: { visitors: number; prevVisitors: number; items: number; prevItems: number };
  month: { month: string; visitors: number };
  supportCustomers: number;
}

interface MonthDays {
  month: string;
  days: { day: string; visitors: number }[];
  total: number;
}

export interface SearchParams {
  q: string;
  /** 상세 검색 칸. ""이면 상세 검색 없음. */
  field: string;
  fq: string;
  exact: boolean;
}

interface PageParams {
  dir: "asc" | "desc";
  page: number;
  pageSize: number;
}

export type ProvisionSort = "date" | "name" | "handler";
export type VisitSort = "name" | "birth" | "dates";
export type LifeSort = "date" | "name" | "birth";

export interface ProvisionRow {
  id: number;
  customerId: number | null;
  customerName: string;
  customerBirth: string | null;
  providedAt: string;
  handledBy: string | null;
  total: number;
  lifelove: boolean;
  version: number;
  /** 이번 제공 비고. 없으면 빈 글자. */
  note: string;
  items: { name: string; category: string; price: number; quantity: number }[];
}

export interface VisitRow {
  key: string;
  customerId: number | null;
  /** 지워진 고객이면 null(책임자만 본다). */
  name: string | null;
  birth: string | null;
  dates: string[];
}

export interface LifeRow {
  id: number;
  customerId: number | null;
  providedAt: string;
  name: string;
  birth: string | null;
  gender: string | null;
  version: number;
  /** 책임자에게만 온다. */
  userType?: string;
  category?: string;
}

interface Paged {
  total: number;
  page: number;
  pageSize: number;
}

export const PAGE_SIZES = [10, 20, 50, 100] as const;
const statsKey = ["stats"] as const;

/** 제공을 고치거나 지운 뒤 다시 불러올 것: 통계, 고객(제공 현황), 교환할 제공 목록. */
export function refreshAfterProvisionChange(qc: QueryClient) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: statsKey }),
    qc.invalidateQueries({ queryKey: ["customers"] }),
    qc.invalidateQueries({ queryKey: ["provisions"] }),
  ]);
}

/**
 * 그사이 다른 자리에서 바뀌었거나 지워진 경우의 안내. 목록을 새로 불러온 뒤 보여 준다.
 * 열린 창은 옛 판을 들고 있어 다시 눌러도 같으므로 닫는다.
 */
export function goneMessage(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  if (err.code === "STALE") return "그사이 다른 자리에서 바뀌었어요. 목록을 새로 불러왔으니 다시 확인하세요.";
  if (err.code === "PROVISION_NOT_FOUND") return "이미 지워진 제공 내역이에요. 목록을 새로 불러왔어요.";
  if (err.code === "NOT_LIFELOVE") return "이미 생명사랑 표시가 없는 제공이에요. 목록을 새로 불러왔어요.";
  return null;
}

function qs(o: Record<string, string | number | boolean | undefined>): string {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) {
    if (v === undefined || v === "" || v === false) continue;
    s.set(k, v === true ? "1" : String(v));
  }
  const out = s.toString();
  return out ? `?${out}` : "";
}

const searchQs = (p: SearchParams) => ({ q: p.q, ...(p.field && p.fq ? { field: p.field, fq: p.fq, exact: p.exact } : {}) });

export function useOverview() {
  return useQuery({ queryKey: [...statsKey, "overview"], queryFn: () => api.get<Overview>("/api/stats/overview") });
}

export function useMonthDays(month: string | null) {
  return useQuery({
    queryKey: [...statsKey, "month", month],
    queryFn: () => api.get<MonthDays>(`/api/stats/month${qs({ month: month ?? "" })}`),
    enabled: month !== null,
    placeholderData: keepPreviousData,
  });
}

interface ProvisionQuery extends SearchParams {
  from: string;
  to: string;
  sort: ProvisionSort;
}
const provisionQs = (p: ProvisionQuery & Partial<PageParams>) =>
  qs({ from: p.from, to: p.to, sort: p.sort, dir: p.dir, page: p.page, pageSize: p.pageSize, ...searchQs(p) });

export function useProvisionList(p: ProvisionQuery & PageParams, enabled = true) {
  return useQuery({
    queryKey: [...statsKey, "provisions", p],
    queryFn: () => api.get<Paged & { provisions: ProvisionRow[] }>(`/api/stats/provisions${provisionQs(p)}`),
    placeholderData: keepPreviousData,
    enabled,
  });
}
export const exportProvisions = (p: ProvisionQuery & { dir: "asc" | "desc" }) =>
  api.get<{ provisions: ProvisionRow[] }>(`/api/stats/provisions/export${provisionQs(p)}`).then((r) => r.provisions);

interface VisitQuery extends SearchParams {
  fy: string;
  sort: VisitSort;
}
const visitQs = (p: VisitQuery & Partial<PageParams>) => qs({ fy: p.fy, sort: p.sort, dir: p.dir, page: p.page, pageSize: p.pageSize, ...searchQs(p) });

export function useVisitList(p: VisitQuery & PageParams) {
  return useQuery({
    queryKey: [...statsKey, "visits", p],
    queryFn: () => api.get<Paged & { visits: VisitRow[] }>(`/api/stats/visits${visitQs(p)}`),
    placeholderData: keepPreviousData,
  });
}
export const exportVisits = (p: VisitQuery & { dir: "asc" | "desc" }) =>
  api.get<{ visits: VisitRow[] }>(`/api/stats/visits/export${visitQs(p)}`).then((r) => r.visits);

interface LifeQuery extends SearchParams {
  quarter: string;
  sort: LifeSort;
}
const lifeQs = (p: LifeQuery & Partial<PageParams>) => qs({ quarter: p.quarter, sort: p.sort, dir: p.dir, page: p.page, pageSize: p.pageSize, ...searchQs(p) });

export function useLifeList(p: LifeQuery & PageParams) {
  return useQuery({
    queryKey: [...statsKey, "lifelove", p],
    queryFn: () => api.get<Paged & { lifelove: LifeRow[] }>(`/api/stats/lifelove${lifeQs(p)}`),
    placeholderData: keepPreviousData,
  });
}
export const exportLife = (p: LifeQuery & { dir: "asc" | "desc" }) =>
  api.get<{ lifelove: LifeRow[] }>(`/api/stats/lifelove/export${lifeQs(p)}`).then((r) => r.lifelove);

// ── 고치기·지우기(담당자는 승인 요청, 202) ──

type Maybe202<T> = T | { approval: { id: number } };
function applied<T extends object>(r: Maybe202<T>): Applied<T> {
  if ("approval" in r) return { kind: "requested", approvalId: r.approval.id };
  return { kind: "done", value: r };
}

export async function editProvision(
  id: number,
  body: { version: number; customerId?: number; handledBy?: string; confirm?: { lifeloveRepeat: boolean } },
) {
  return applied(await api.patch<Maybe202<{ provision: { id: number; version: number } }>>(`/api/provisions/${id}`, body));
}
export async function deleteProvision(id: number, version: number) {
  return applied(await api.post<Maybe202<{ deleted: { id: number } }>>(`/api/provisions/${id}/delete`, { version }));
}
export async function cancelLifelove(id: number, version: number) {
  return applied(await api.post<Maybe202<{ provision: { id: number; version: number } }>>(`/api/provisions/${id}/lifelove-cancel`, { version }));
}
