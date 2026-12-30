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
  /** 찾을 칸. ""이면 모든 칸. */
  field: string;
  /** 정확히 일치(글자가 똑같은 것만). */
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
  /** 처리한 계정(글자). 화면에는 handlerOf로 이름을 보인다. */
  handledBy: string | null;
  /** 그 계정의 직원 이름. 맞는 계정이 없는 옛 기록이면 null. */
  handlerName: string | null;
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
export const statsKey = ["stats"] as const;

/** 이 결과를 물은 조건(asked). 새로 찾는 동안 앞 결과를 둘 때 "‘박가’로 찾은 …" 같은 글이 앞서 바뀌지 않게. */
const askedBy = <P>(p: P) => <R extends object>(r: R): R & { asked: P } => ({ ...r, asked: p });

/**
 * 제공을 고치거나 지운 뒤 다시 불러올 것: 통계, 고객(제공 현황), 교환할 제공 목록.
 * removedId: 지워진 제공. 아직 열려 있는 판이 없어진 제공을 다시 묻지 않게 뺀다.
 */
export function refreshAfterProvisionChange(qc: QueryClient, removedId?: number) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: statsKey, predicate: ({ queryKey: k }) => removedId === undefined || k[1] !== "provision" || k[2] !== removedId }),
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
  if (err.code === "ALREADY_LIFELOVE") return "이미 생명사랑으로 표시한 제공이에요. 목록을 새로 불러왔어요.";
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

/** 서버는 모든 칸에서 찾을 말(q)과 고른 칸에서 찾을 말(fq)을 따로 받는다. */
const searchQs = (p: SearchParams) => (p.q ? { ...(p.field ? { field: p.field, fq: p.q } : { q: p.q }), exact: p.exact } : {});

export function useOverview() {
  return useQuery({ queryKey: [...statsKey, "overview"], queryFn: () => api.get<Overview>("/api/stats/overview") });
}

/** open: 창이 열려 있는지. 닫힌 뒤에는 새로 받지 않고, 나가는 동안 보일 것만 그대로 둔다. */
export function useMonthDays(month: string | null, open: boolean) {
  return useQuery({
    queryKey: [...statsKey, "month", month],
    queryFn: () => api.get<MonthDays>(`/api/stats/month${qs({ month: month ?? "" })}`),
    enabled: open && month !== null,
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
    queryFn: () => api.get<Paged & { provisions: ProvisionRow[] }>(`/api/stats/provisions${provisionQs(p)}`).then(askedBy(p)),
    placeholderData: keepPreviousData,
    enabled,
  });
}
export const exportProvisions = (p: ProvisionQuery & { dir: "asc" | "desc" }) =>
  api.get<{ provisions: ProvisionRow[] }>(`/api/stats/provisions/export${provisionQs(p)}`).then((r) => r.provisions);

/** 제공을 받은 고객의 지금 정보(지워진 고객이면 null). */
interface ProvisionCustomer {
  id: number;
  gender: string | null;
  phone: string | null;
}

export const provisionKey = (id: number | null) => [...statsKey, "provision", id] as const;

interface OpenedProvision {
  provision: ProvisionRow;
  customer: ProvisionCustomer | null;
  /** 담당자에게만: 이 제공에 이미 기다리는 승인 요청이 있다는 안내. 없으면 null. */
  waiting: string | null;
}

/** 판에 띄울 제공 한 건. 열 때마다 새로 받고, 받는 동안은 목록에 있던 줄(seed)을 보여 준다. */
export function useProvision(id: number | null, seed?: ProvisionRow) {
  return useQuery({
    queryKey: provisionKey(id),
    queryFn: () => api.get<OpenedProvision>(`/api/stats/provisions/${id}`),
    enabled: id !== null,
    placeholderData: seed ? { provision: seed, customer: null, waiting: null } : undefined,
    staleTime: 0,
  });
}

export interface Candidate {
  id: number;
  name: string;
  birth: string | null;
  gender: string | null;
  phone: string | null;
  /** 이 제공의 달에 이미 받은 날. 있으면 이 고객으로는 옮길 수 없고, 그달 제공과 고객을 맞바꿀 수만 있다. */
  receivedOn: string | null;
  /** 고객을 맞바꿀 수 있는 그달의 제공. */
  swaps: SwapTarget[];
}
/** 고객을 맞바꿀 상대 제공(#21). */
export interface SwapTarget {
  id: number;
  version: number;
  providedAt: string;
  lifelove: boolean;
  total: number;
  items: { name: string; quantity: number }[];
}
/** 이 제공을 옮겨 줄 고객 찾기(이름 앞부분, 지원 중인 고객만). */
export function useCandidates(provisionId: number, q: string) {
  return useQuery({
    queryKey: [...statsKey, "provision", provisionId, "candidates", q],
    queryFn: () => api.get<{ customers: Candidate[] }>(`/api/stats/provisions/${provisionId}/candidates${qs({ q })}`).then((r) => r.customers),
    enabled: q !== "",
    staleTime: 0,
  });
}

/** 그 고객이 그날 받은 제공(시각 순). ←→로 날을 옮기면 새로 올 때까지 앞날 것을 둔다(isPlaceholderData). 다른 고객 것은 두지 않는다. */
export function useVisitDay(customerId: number | null, day: string | null) {
  return useQuery({
    queryKey: [...statsKey, "visitDay", customerId, day],
    queryFn: () => api.get<{ provisions: ProvisionRow[] }>(`/api/stats/visits/day${qs({ customerId: customerId ?? "", day: day ?? "" })}`).then((r) => r.provisions),
    enabled: customerId !== null && day !== null,
    placeholderData: (before, query) => (query?.queryKey[2] === customerId ? before : undefined),
  });
}

interface VisitQuery extends SearchParams {
  from: string;
  to: string;
  sort: VisitSort;
}
const visitQs = (p: VisitQuery & Partial<PageParams>) => qs({ from: p.from, to: p.to, sort: p.sort, dir: p.dir, page: p.page, pageSize: p.pageSize, ...searchQs(p) });

export function useVisitList(p: VisitQuery & PageParams, enabled = true) {
  return useQuery({
    queryKey: [...statsKey, "visits", p],
    queryFn: () => api.get<Paged & { visits: VisitRow[] }>(`/api/stats/visits${visitQs(p)}`).then(askedBy(p)),
    placeholderData: keepPreviousData,
    enabled,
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
    queryFn: () => api.get<Paged & { lifelove: LifeRow[] }>(`/api/stats/lifelove${lifeQs(p)}`).then(askedBy(p)),
    placeholderData: keepPreviousData,
  });
}
export const exportLife = (p: LifeQuery & { dir: "asc" | "desc" }) =>
  api.get<{ lifelove: LifeRow[] }>(`/api/stats/lifelove/export${lifeQs(p)}`).then((r) => r.lifelove);

/** 화면에 보일 처리자. 이름을 모르는 옛 기록은 적힌 그대로, 없으면 null. */
export const handlerOf = (p: { handledBy: string | null; handlerName: string | null }) => p.handlerName ?? p.handledBy;

export interface Handler {
  login: string;
  name: string;
}
export const handlersKey = [...statsKey, "handlers"] as const;
/** 처리자로 고를 수 있는 직원 명단(지금 쓰는 계정). */
export const useHandlers = () =>
  useQuery({ queryKey: handlersKey, queryFn: () => api.get<{ handlers: Handler[] }>("/api/stats/handlers").then((r) => r.handlers) });

// ── 고치기·지우기(담당자는 승인 요청, 202) ──

/** 이 제공에 다른 승인 요청이 이미 기다릴 때의 안내. 그 밖의 오류면 null. */
export const alreadyRequested = (err: unknown): string | null => (err instanceof ApiError && err.code === "ALREADY_REQUESTED" ? err.message : null);

type Maybe202<T> = T | { approval: { id: number } };
function applied<T extends object>(r: Maybe202<T>): Applied<T> {
  if ("approval" in r) return { kind: "requested", approvalId: r.approval.id };
  return { kind: "done", value: r };
}

export async function editProvision(
  id: number,
  body: { version: number; customerId?: number; swapWith?: { id: number; version: number }; handledBy?: string; confirm?: { lifeloveRepeat: boolean } },
) {
  return applied(await api.patch<Maybe202<{ provision: { id: number; version: number } }>>(`/api/provisions/${id}`, body));
}
export async function deleteProvision(id: number, version: number) {
  return applied(await api.post<Maybe202<{ deleted: { id: number } }>>(`/api/provisions/${id}/delete`, { version }));
}
/** 빠뜨린 생명사랑 표시 붙이기. 그 고객이 그 분기에 이미 받았으면 확인을 묻는다(CONFIRM_REQUIRED). */
export async function addLifelove(id: number, body: { version: number; confirm?: { lifeloveRepeat: boolean } }) {
  return applied(await api.post<Maybe202<{ provision: { id: number; version: number } }>>(`/api/provisions/${id}/lifelove-add`, body));
}
export async function cancelLifelove(id: number, version: number) {
  return applied(await api.post<Maybe202<{ provision: { id: number; version: number } }>>(`/api/provisions/${id}/lifelove-cancel`, { version }));
}
