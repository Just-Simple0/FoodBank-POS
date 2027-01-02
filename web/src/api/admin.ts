import { keepPreviousData, useQuery, type QueryClient } from "@tanstack/react-query";
import type { ChangeNote } from "../features/changes/useChanges";
import { api, ApiError, connectionLost, send } from "./client";
import type { AutoBackup } from "./dashboard";
import { counted } from "./http";
import { SCREEN_ID } from "./screen";
import { errorOf, jsonInit } from "./http";
import type { ImportMode, ImportSummary } from "./customers";
import { meKey, pinStaffKey, type PcKind, type Role } from "./me";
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
  /** 알림에 적힌 직원의 지금 이름(삭제한 직원도). */
  who?: string | null;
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
  /** 새 버전이 있을 때만: 지금 버전 뒤로 바뀌는 점. 받지 못했으면 null이고, 그래도 업데이트할 수 있다. */
  notes?: ChangeNote[] | null;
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
/** reload: 끝나면 모든 PC의 화면도 새로 고침. 이번 업데이트에만 쓴다. */
export const startUpdate = (reload: boolean) => api.post<UpdateInfo>("/api/admin/update", { reload });

export interface BeforeUpdate {
  /** 지금 쓰고 있는 다른 PC. staff가 null이면 잠겨 있다. unsaved가 null이면 화면의 소식이 없어 모른다. */
  pcs: { pc: string; staff: string | null; unsaved: boolean | null }[];
  /** 창구에서 기다리는 고객 수. */
  waiting: number;
}
/** 시작하기 전에 볼 것. 창이 열려 있는 동안 10초마다 다시 본다. */
export function useBeforeUpdate(open: boolean) {
  return useQuery({
    queryKey: [...updateKey, "before"],
    queryFn: () => api.get<BeforeUpdate>(`/api/admin/update/before?screen=${SCREEN_ID}`),
    enabled: open,
    // 지난번에 본 것은 이미 낡았다.
    gcTime: 0,
    staleTime: 0,
    refetchInterval: 10_000,
    retry: false,
  });
}

// ── 탭 배지 ──

export interface Summary {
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

/** 책임자 메뉴 옆에 띄울 처리할 일 수(기다리는 승인 요청). 관리 화면 탭 배지와 같은 값을 1분마다, 창으로 돌아올 때마다 다시 센다. */
export function useWaitingCount(enabled: boolean) {
  return useQuery({ ...summaryQuery, select: (s: Summary) => s.pendingApprovals, enabled });
}

// ── 직원 ──

/** 직원의 이름을 바꾸거나 삭제한 뒤. 처리자·요청자 이름이 보이는 이 창의 다른 화면도 다시 받는다. 내 상태와 직원 고르기 목록은 문의 것(shared)에 있다. */
export function refreshAfterStaffChange(qc: QueryClient, shared: QueryClient) {
  return Promise.all([refreshAfterApproval(qc), shared.invalidateQueries({ queryKey: pinStaffKey }), shared.invalidateQueries({ queryKey: meKey, exact: true })]);
}

export type UserStatus = "active" | "disabled";
/** 표에 적는 한 가지 상태. 여럿이면 서버가 앞의 것을 고른다: 사용 중지 > 잠김 > PIN 없음 > 임시 PIN > 사용 중. */
export type UserState = "disabled" | "locked" | "no_pin" | "temp" | "active";

export interface AdminUser {
  id: number;
  displayName: string;
  role: Role;
  status: UserStatus;
  state: UserState;
  /** 이 직원을 만든 책임자. */
  approvedByName?: string;
  createdAt: string;
  /** PIN으로 들어온 마지막 때와 그 PC. */
  lastLoginAt: string | null;
  lastLoginDevice: string | null;
  /** 직원 고르기에 쓰는 PIN: 받았는지, 임시 PIN인지, 틀려서 잠긴 PC가 있는지. */
  pin: { set: boolean; mustChange: boolean; locked: boolean };
  /** PIN을 다 틀려 잠긴 PC와 그때(먼저 잠긴 것부터). 다른 PC에서는 그대로 쓴다. */
  pinLocks: { device: string; at: string }[];
  /** 이 책임자를 고른 '책임자만 쓰는 PC'. sole: 이 사람이 빠지면 아무도 못 쓰는 PC. */
  managerDevices: { id: number; name: string; sole: boolean }[];
}

export function useUsers() {
  return useQuery({
    queryKey: [...adminKey, "users"],
    queryFn: () => api.get<{ users: AdminUser[] }>("/api/admin/users").then((r) => r.users),
  });
}

export const updateUser = (id: number, patch: { name?: string; role?: Role; status?: UserStatus }) => api.patch<{ user: AdminUser }>(`/api/admin/users/${id}`, patch);
/** 되돌릴 수 없다. 지난 기록에는 이름이 남는다. */
export const deleteUser = (id: number) => api.post<{ ok: true; removed: boolean }>(`/api/admin/users/${id}/delete`);
export const giveTempPin = (id: number, pin: string) => api.post<{ ok: true }>(`/api/admin/users/${id}/pin`, { pin });
export const unlockPin = (id: number) => api.post<{ ok: true }>(`/api/admin/users/${id}/pin/unlock`);
export const addUser = (body: { name: string; role: Role; pin: string }) => api.post<{ user: AdminUser }>("/api/admin/users", body);

// ── PC ──

export interface Pc {
  id: number;
  kind: PcKind;
  name: string;
  status: "active" | "suspended";
  /** 책임자만 쓰는 PC면 고른 책임자. blocked: 책임자가 아니게 됐거나 사용 중지돼 못 들어온다. */
  managers: { id: number; name: string; blocked: boolean }[];
  /** 책임자만 쓰는 PC인데 들어올 사람이 하나도 없다. */
  nobody: boolean;
  browser: string | null;
  os: string | null;
  registeredAt: string | null;
  registeredByName: string | null;
  /** 아직 아무도 쓰지 않았으면 null. */
  lastUsedAt: string | null;
  suspendedAt: string | null;
  suspendedByName: string | null;
  /** 지금 PIN을 넣고 쓰는 직원. */
  currentUser: { id: number; name: string } | null;
  /** 지금 이 화면을 보고 있는 PC. */
  current: boolean;
}

/** 등록 링크. 주소와 번호는 만들 때 한 번만 온다(NewInvite). */
export interface Invite {
  id: number;
  kind: Exclude<PcKind, "main">;
  name: string;
  managers: { id: number; name: string }[];
  /** 이미 있는 PC(deviceId)를 다시 등록하는 링크. */
  reregister: boolean;
  deviceId: number | null;
  createdByName: string;
  createdAt: string;
  expiresAt: string;
  /** 등록 번호를 넣을 수 있는지. 틀린 번호가 여러 번 왔으면 false이고 링크만 된다. */
  numberUsable: boolean;
}
export interface NewInvite {
  invite: Invite;
  url: string;
  code: string;
}

export const pcsKey = [...adminKey, "devices"] as const;

/** 다른 PC가 여는 앱 주소. */
export interface PublicAddress {
  state: "off" | "checking" | "on" | "no_tailscale" | "not_allowed" | "conflict" | "failed";
  /** on이 아니면 마지막으로 열려 있던 주소. */
  url: string | null;
  changedAt: string | null;
  previousUrl?: string;
  /** on이 아닌 까닭이나 할 일. */
  message?: string;
  /** 메인 PC 전용 포트가 밖으로 이어져 있음. */
  localPortExposed?: true;
}

export function usePublicAddress() {
  return useQuery({ queryKey: [...adminKey, "public-address"], queryFn: () => api.get<PublicAddress>("/api/admin/public-address"), refetchInterval: 60_000 });
}

/** PC와 기다리는 등록 링크. 기다리는 것이 있으면 몇 초마다 다시 받아, 등록되면 저절로 바뀐다. */
export function usePcs() {
  return useQuery({
    queryKey: pcsKey,
    queryFn: () => api.get<{ devices: Pc[]; invites: Invite[] }>("/api/admin/devices"),
    refetchInterval: (q) => (q.state.data?.invites.length ? 4_000 : 60_000),
    staleTime: 0,
  });
}

export type InviteBody = { kind: "shared"; name: string } | { kind: "managers"; name: string; managerIds: number[] } | { deviceId: number };
export const createInvite = (body: InviteBody) => api.post<NewInvite>("/api/admin/device-invites", body);
export const cancelInvite = (id: number) => api.post<{ ok: true }>(`/api/admin/device-invites/${id}/cancel`);
/** 쓰는 사람. */
type PcAccess = { kind: "shared" } | { kind: "managers"; managerIds: readonly number[] };
/** was: 고치기 시작할 때 화면이 본 쓰는 사람. 그사이 달라졌으면 서버가 저장하지 않는다(DEVICE_CHANGED). ended: 이 일로 쓰던 사람의 화면이 닫혔는지. */
export const updatePc = (id: number, patch: { name: string } | (PcAccess & { was: { kind: Exclude<PcKind, "main">; managerIds: readonly number[] } })) => api.patch<{ device: Pc; ended: boolean }>(`/api/admin/devices/${id}`, patch);
export const suspendPc = (id: number) => api.post<{ device: Pc }>(`/api/admin/devices/${id}/suspend`);
export const resumePc = (id: number) => api.post<{ device: Pc }>(`/api/admin/devices/${id}/resume`);
export const deletePc = (id: number) => api.post<{ ok: true }>(`/api/admin/devices/${id}/delete`);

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
  /** PC 기록이면 그 PC의 이름. */
  device: string | null;
  /** 이 일을 한 PC의 이름. */
  via?: string | null;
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
  /** 이 요청을 보낸 PC의 이름. */
  fromDevice?: string;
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

// ── 매일 자동 백업(#106) ──

const autoBackupKey = [...adminKey, "backup", "schedule"] as const;

export function useAutoBackup() {
  return useQuery({
    queryKey: autoBackupKey,
    queryFn: () => api.get<AutoBackup>("/api/admin/backup/schedule"),
    refetchInterval: (q) => (q.state.data?.state === "running" ? 10_000 : 60_000),
  });
}

/** 시각을 바꾼다. from은 보고 있던 시각(그사이 바뀌었으면 STALE). next는 다음에 백업할 때이고, null이면 10분 안에 한다. */
export async function changeBackupTime(qc: QueryClient, from: string, at: string): Promise<string | null> {
  const { next, ...now } = await api.put<AutoBackup & { next: string | null }>("/api/admin/backup/schedule", { from, at });
  qc.setQueryData<AutoBackup>(autoBackupKey, now);
  void qc.invalidateQueries({ queryKey: ["dashboard"] });
  return next;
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
export const exportBackup = (password: string): Promise<{ blob: Blob; filename: string }> => counted("writes", () => backupFile(password));

async function backupFile(password: string): Promise<{ blob: Blob; filename: string }> {
  const res = await send("/api/admin/backup/export", jsonInit("POST", { password }, "application/octet-stream, application/json"));
  if (!res.ok) throw await errorOf(res, "백업 파일을 만들지 못했어요. 잠시 뒤 다시 시도하세요.");
  let blob: Blob;
  try {
    blob = await res.blob();
  } catch {
    // 중간에 끊기면 받은 조각은 풀리지 않으므로 버린다. 책임자가 이 PC를 중지해서일 수도 있다.
    connectionLost();
    throw new ApiError(0, "BACKUP_INTERRUPTED", "백업 파일을 받는 중에 끊겼어요. 다시 시도하세요.");
  }
  const m = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "");
  return { blob, filename: m?.[1] ?? "foodbank-pos-backup.posbak" };
}
