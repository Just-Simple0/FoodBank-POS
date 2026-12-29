import { keepPreviousData, useQuery, type QueryClient } from "@tanstack/react-query";
import { ApiError, api } from "./client";
import type { ImportMode, ImportSummary } from "./customers";
import type { Device, Role } from "./me";
import { policiesKey, productsKey } from "./products";
import { refreshAfterProvisionChange } from "./stats";

/** 관리 화면(7단계). 책임자만 쓴다. 가짜 데이터로만 시험한다. */

export const adminKey = ["admin"] as const;

/** 계정·요청·알림을 바꾼 뒤 다시 받을 것. 탭 배지와 메뉴 배지도 함께. */
export function refreshAdmin(qc: QueryClient) {
  return qc.invalidateQueries({ queryKey: adminKey });
}

/**
 * 승인하면 고객·상품·제공이 바뀐다. 이 앱의 다른 화면이 들고 있던 목록·판도 함께 다시 받는다(#22).
 * 승인하지 못했을 때도 부른다: 그사이 다른 자리에서 바뀐 것이 까닭일 때가 많다.
 */
export function refreshAfterApproval(qc: QueryClient) {
  return Promise.all([
    refreshAdmin(qc),
    refreshAfterProvisionChange(qc),
    ...[productsKey, policiesKey, ["dashboard"], ["me", "approvals"]].map((queryKey) => qc.invalidateQueries({ queryKey })),
  ]);
}

// ── 알림 ──

export interface Notification {
  id: number;
  kind: string;
  detail: Record<string, unknown>;
  createdAt: string;
  resolvedBy: number | null;
  resolvedAt: string | null;
}

type NotificationList = { notifications: Notification[] };
const notificationsQuery = (open: boolean) => ({
  queryKey: [...adminKey, "notifications", open ? "open" : "all"],
  queryFn: () => api.get<NotificationList>(`/api/admin/notifications${open ? "?open=1" : ""}`),
});

export function useNotifications(open: boolean) {
  return useQuery({ ...notificationsQuery(open), select: (r: NotificationList) => r.notifications, placeholderData: keepPreviousData });
}

export const resolveNotification = (id: number) => api.post<{ ok: true }>(`/api/admin/notifications/${id}/resolve`);

// ── 프로그램 업데이트(11단계) ──

export interface UpdateRun {
  state: "queued" | "running" | "done";
  from: string;
  to: string;
  startedAt: string;
  finishedAt?: string;
  ok?: boolean;
  message?: string;
}

export interface UpdateInfo {
  current: string;
  latest: string | null;
  newer: boolean;
  checkedAt: string | null;
  checkError: string | null;
  /** screen: 이 화면에서 업데이트(.exe로 설치한 메인 PC). unavailable: 설치 파일로 깐 곳이 아님(개발 PC 등). */
  mode: "screen" | "unavailable";
  run: UpdateRun | null;
  running: boolean;
}

const updateKey = [...adminKey, "update"] as const;

/**
 * 버전과 업데이트 진행 상황. 업데이트하는 동안에는 앱이 잠깐 멈추므로, 진행 중이면 10초마다 다시 묻는다.
 * 업데이트를 모르는 서버(404)는 null.
 */
export function useUpdateInfo() {
  return useQuery({
    queryKey: updateKey,
    queryFn: async () => {
      try {
        return await api.get<UpdateInfo>("/api/admin/update");
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return null;
        throw err;
      }
    },
    // 실패해도 마지막으로 받은 값(진행 중)이 남아 있으므로 앱이 다시 켜질 때까지 계속 묻는다.
    refetchInterval: (q) => (q.state.data?.running ? 10_000 : false),
    retry: false,
  });
}

export const checkUpdate = () => api.post<UpdateInfo>("/api/admin/update/check");
export const startUpdate = () => api.post<UpdateInfo>("/api/admin/update");

// ── 탭 배지 ──

export interface Summary {
  pendingUsers: number;
  pendingApprovals: number;
  openNotifications: number;
}

const summaryQuery = {
  queryKey: [...adminKey, "summary"],
  queryFn: () => api.get<Summary>("/api/admin/summary"),
  refetchInterval: 60_000,
};

export function useSummary() {
  return useQuery(summaryQuery);
}

/** 책임자 메뉴 옆에 띄울 처리할 일 수(기다리는 승인 요청 + 승인 대기 계정). 관리 화면 탭 배지와 같은 값을 1분마다, 창으로 돌아올 때마다 다시 센다. */
export function useWaitingCount(enabled: boolean) {
  return useQuery({ ...summaryQuery, select: (s: Summary) => s.pendingApprovals + s.pendingUsers, enabled });
}

// ── 사용자 ──

export type UserStatus = "pending" | "active" | "disabled";

export interface AdminUser {
  id: number;
  /** Tailscale 로그인. 사무실 PC 전용 직원은 null. */
  login: string | null;
  mainPcOnly: boolean;
  displayName: string | null;
  role: Role;
  status: UserStatus;
  approvedAt: string | null;
  /** 승인한(사무실 PC 전용 직원이면 만든) 책임자. */
  approvedByName?: string;
  createdAt: string;
  lastSeenAt: string | null;
  activeDevices: number;
  /** 공용 계정(사무실 PC들이 로그인한 사무실 계정): 이 계정의 기기에서는 직원을 고르고 PIN을 넣는다. */
  sharedAccount: boolean;
  /** 사무실 PC에서 고를 때 쓰는 PIN: 받았는지, 임시 PIN인지, 틀려서 잠겼는지. */
  pin: { set: boolean; mustChange: boolean; locked: boolean };
  /** PIN이 잠긴 때. */
  pinLockedAt?: string;
}

export function useUsers() {
  return useQuery({
    queryKey: [...adminKey, "users"],
    queryFn: () => api.get<{ users: AdminUser[] }>("/api/admin/users").then((r) => r.users),
  });
}

export const approveUser = (id: number, role: Role) => api.post<{ user: AdminUser }>(`/api/admin/users/${id}/approve`, { role });
export const updateUser = (id: number, patch: { role?: Role; status?: "active" | "disabled" }) =>
  api.patch<{ user: AdminUser }>(`/api/admin/users/${id}`, patch);

export function useUserDevices(id: number | null) {
  return useQuery({
    queryKey: [...adminKey, "users", id, "devices"],
    queryFn: () => api.get<{ devices: Device[] }>(`/api/admin/users/${id}/devices`).then((r) => r.devices),
    enabled: id !== null,
  });
}

export const giveTempPin = (id: number, pin: string) => api.post<{ ok: true }>(`/api/admin/users/${id}/pin`, { pin });
export const unlockPin = (id: number) => api.post<{ ok: true }>(`/api/admin/users/${id}/pin/unlock`);
export const addMainPcUser = (body: { name: string; role: Role; pin: string }) => api.post<{ user: AdminUser }>("/api/admin/users", body);
export const setSharedAccount = (id: number, shared: boolean) => api.post<{ user: AdminUser }>(`/api/admin/users/${id}/shared`, { shared });

export const revokeDevice = (id: number) => api.post<{ device: Device }>(`/api/admin/devices/${id}/revoke`);
export const unblockDevice = (id: number) => api.post<{ device: Device }>(`/api/admin/devices/${id}/unblock`);

// ── 감사 기록 ──

export const AUDIT_GROUPS = ["all", "accounts", "approvals", "customers", "products", "provisions", "data", "legacy"] as const;
export type AuditGroup = (typeof AUDIT_GROUPS)[number];
export type AuditWho = "all" | "actor" | "target";

export interface AuditLog {
  id: number;
  type: string;
  at: string;
  actor: string | null;
  actorName: string | null;
  /** 종류 묶음. 옮겨 온 예전 앱 기록은 "legacy", 모르는 종류는 null. */
  group: Exclude<AuditGroup, "all"> | null;
  target: { id: number; login: string | null; name: string | null } | null;
  /** 고객·상품·제공·요청의 지금 이름(지워졌으면 null). */
  subject: string | null;
  /** 기기 기록이면 기기 이름. */
  device: string | null;
  data: Record<string, unknown>;
  source: string;
}

export interface AuditQuery {
  group: AuditGroup;
  who: AuditWho;
  q: string;
}

export interface AuditPage {
  logs: AuditLog[];
  total: number;
  page: number;
  pageSize: number;
}

export function auditPath(p: AuditQuery, page: number): string {
  const s = new URLSearchParams();
  if (p.group !== "all") s.set("group", p.group);
  if (p.q) {
    s.set("q", p.q);
    if (p.who !== "all") s.set("who", p.who);
  }
  if (page > 1) s.set("page", String(page));
  const qs = s.toString();
  return `/api/admin/audit-logs${qs ? `?${qs}` : ""}`;
}

export function useAuditLogs(p: AuditQuery, page: number) {
  return useQuery({
    queryKey: [...adminKey, "audit", p, page],
    queryFn: () => api.get<AuditPage>(auditPath(p, page)),
    placeholderData: keepPreviousData,
  });
}

// ── 승인 요청 ──

export type ApprovalStatus = "pending" | "approved" | "rejected" | "cancelled";

export interface Approval {
  id: number;
  type: string;
  targetId: number | null;
  payload: Record<string, unknown> | null;
  changes: Record<string, { from: unknown; to: unknown }> | null;
  status: ApprovalStatus;
  requestedBy: string;
  requestedByName: string | null;
  requestedAt: string;
  decidedBy: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  note: string | null;
  result: Record<string, unknown> | null;
  /** 고객 고치기·지우기 요청의 지금 고객. 이미 지워졌으면 null. */
  target?: { name: string; birth: string | null } | null;
  // ── 책임자의 승인 화면에만 오는 것 ──
  /** 담당자가 이 요청과 함께 고쳐 바로 저장된 비고(#34). 비웠으면 "". */
  savedNote?: string;
  /** 사무실 PC에서 고른 직원으로 보낸 요청. */
  fromMainPc?: boolean;
  /** 한 번에 함께 보낸 고객 등록 모두(이 요청도 들어 있다, #38). */
  batch?: { id: number; name: string | null; status: ApprovalStatus }[];
  /** 제공 요청의 지금 제공 내역. */
  provision?: { handledBy: string | null; handlerName: string | null; total: number; items: { name: string; quantity: number }[] };
  /** 대상(고객·상품·제공)이 그사이 지워졌다. */
  targetGone?: boolean;
  /** 내 요청 목록에서, 대상 고객이 지금 내가 볼 수 없는 고객(담당자에게 비지원)이면 true. 이때 target은 null. */
  targetHidden?: boolean;
}

export function useApprovals(status: ApprovalStatus) {
  return useQuery({
    queryKey: [...adminKey, "approvals", status],
    queryFn: () => api.get<{ approvals: Approval[] }>(`/api/admin/approvals?status=${status}`).then((r) => r.approvals),
    // 새 요청이나 다른 책임자의 처리를 놓치지 않게 1분마다, 창으로 돌아올 때마다 다시 받는다.
    refetchInterval: 60_000,
    staleTime: 0,
    // 상태를 바꾸면 이전 목록(승인·거부 단추가 달린)을 잠깐이라도 보여 주지 않는다.
  });
}

/** 엑셀 올리기 요청을 지금 승인하면 반영될 줄. */
export interface BulkPreview {
  summary: ImportSummary;
  stop: { id: number; name: string; birth: string | null; region1: string; lastVisit: string | null }[];
  added: { row: number; name: string; birth: string | null; region1: string; userType: string }[];
  updated: { id: number; name: string; birth: string | null; changes: Record<string, { from: unknown; to: unknown }> }[];
}
/** 엑셀 올리기 요청에 담긴 것. */
export interface BulkRequest {
  rowCount?: number;
  mode?: ImportMode;
  fileName?: string;
  summary?: ImportSummary;
  stop?: { id: number; name: string; birth: string | null }[];
}

/** 판에 띄울 요청 하나. 받는 동안은 목록에 있던 줄(seed)을 보여 준다. 그사이 다른 책임자가 처리하면 판에서 알 수 있게 1분마다 다시 받는다. */
export function useApproval(id: number | null, seed?: Approval) {
  return useQuery({
    queryKey: [...adminKey, "approvals", "one", id],
    queryFn: () => api.get<{ approval: Approval; preview?: BulkPreview }>(`/api/admin/approvals/${id}`),
    enabled: id !== null,
    placeholderData: seed ? { approval: seed } : undefined,
    staleTime: 0,
    refetchInterval: 60_000,
  });
}

/** expected: 엑셀 올리기에서 요청할 때와 숫자가 달라졌을 때, 화면에서 보고 승인하는 새 결과. */
export const approveRequest = (id: number, allowDuplicate = false, expected?: ImportSummary) =>
  api.post<{ approval: Approval }>(`/api/admin/approvals/${id}/approve`, { allowDuplicate, expected });
/** 거부 사유는 고르지 않아도 된다(200자까지). 요청을 보낸 사람이 내 정보에서 본다. */
export const rejectRequest = (id: number, note = "") => api.post<{ approval: Approval }>(`/api/admin/approvals/${id}/reject`, { note });
export const REJECT_NOTE_MAX = 200;

/** 이름·생년월일이 같은 고객이 있어 다시 물어야 하는 승인. */
export const isDuplicate = (err: unknown) => err instanceof ApiError && err.code === "DUPLICATE";

// ── 데이터 관리 ──

export interface VisitBackupRow {
  day: string;
  customerId: number | null;
  /** 고객 번호. 옮겨 온 방문이면 옛 앱의 이용자 ID. */
  customerRef: string | null;
  name: string | null;
}

export const backupVisits = (from: string, to: string) =>
  api.get<{ visits: VisitBackupRow[] }>(`/api/admin/backup/visits?from=${from}&to=${to}`).then((r) => r.visits);

export interface RecordCounts {
  provisions: number;
  visits: number;
  approvals: number;
  auditLogs: number;
  loginEvents: number;
  notifications: number;
  deletedRequests: number;
}

export interface OldCustomer {
  id: number;
  name: string;
  birth: string | null;
  status: string;
  region1: string;
  lastVisit: string | null;
  createdAt: string;
}

/** 지울 고객 하나와 화면이 본 판. 정리할 때 그대로 보내, 그사이 방문했거나 고친 고객은 서버가 남긴다. */
export interface PurgeTarget {
  id: number;
  version: string;
}

/** 3년 지난 기록 정리(#45): 지울 기록 건수와 함께 지울 고객. */
export interface OldData {
  cutoff: string;
  counts: RecordCounts;
  phrase: string;
  /** total: 이번에 지울 수. more: 한 번에 다 못 지워 다음에 이어서 지울 수. */
  customers: { total: number; more?: number; first: OldCustomer[]; targets: PurgeTarget[] };
}

export function useOldData() {
  return useQuery({ queryKey: [...adminKey, "cleanup", "records"], queryFn: () => api.get<OldData>("/api/admin/cleanup/records") });
}

export const purgeOldData = (cutoff: string, confirm: string, customers: PurgeTarget[]) =>
  api.post<{ cutoff: string; deleted: RecordCounts; customers: { deleted: number; skipped: number } }>("/api/admin/cleanup/records", { cutoff, confirm, customers });

/** 자세히 보기의 종류마다 한 줄. */
export interface CleanupRowOf {
  customers: OldCustomer;
  provisions: { id: number; providedAt: string; customerName: string; handledBy: string | null; total: number; items: { name: string; quantity: number }[] };
  visits: { id: number; day: string; name: string | null; birth: string | null; customerRef: string | null };
  approvals: Approval;
  auditLogs: AuditLog;
  loginEvents: { id: number; at: string; name: string | null; providers: string[] | null };
  notifications: Notification;
}
export type CleanupKind = keyof CleanupRowOf;

export function useCleanupRows<K extends CleanupKind>(kind: K, page: number) {
  return useQuery({
    queryKey: [...adminKey, "cleanup", "rows", kind, page],
    queryFn: () => api.get<{ cutoff: string; total: number; pageSize: number; rows: CleanupRowOf[K][] }>(`/api/admin/cleanup/rows?kind=${kind}&page=${page}`),
    placeholderData: keepPreviousData,
  });
}

/**
 * 전체 백업 파일을 받는다. 서버가 암호로 잠근 파일을 흘려보내므로 JSON이 아니라 파일로 받는다.
 * 실패하면 서버의 안내 문구를 담은 ApiError.
 */
export async function exportBackup(password: string): Promise<{ blob: Blob; filename: string }> {
  let res: Response;
  try {
    res = await fetch("/api/admin/backup/export", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/octet-stream, application/json" },
      body: JSON.stringify({ password }),
    });
  } catch {
    throw new ApiError(0, "NETWORK", "서버에 연결하지 못했어요. 메인 PC와 Tailscale이 켜져 있는지 확인하세요.");
  }
  if (!res.ok) {
    let e: { error?: unknown; message?: unknown } = {};
    try {
      e = (await res.json()) as typeof e;
    } catch {
      // 본문이 JSON이 아니면 기본 문구.
    }
    throw new ApiError(
      res.status,
      typeof e.error === "string" ? e.error : `HTTP_${res.status}`,
      typeof e.message === "string" ? e.message : "백업 파일을 만들지 못했어요. 잠시 뒤 다시 시도하세요.",
    );
  }
  let blob: Blob;
  try {
    blob = await res.blob();
  } catch {
    // 중간에 끊기면 받은 조각은 풀리지 않으므로 버린다.
    throw new ApiError(0, "BACKUP_INTERRUPTED", "백업 파일을 받는 중에 끊겼어요. 다시 시도하세요.");
  }
  const m = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "");
  return { blob, filename: m?.[1] ?? "foodbank-pos-backup.posbak" };
}
