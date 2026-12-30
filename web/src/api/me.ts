import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { Approval } from "./admin";
import { api, ApiError, limited } from "./client";
import { screenHeader } from "./screen";

/** 마지막 업데이트가 잘 끝나 지금 버전이 된 것. reload: 옛 화면이 모두 스스로 새로 고치기로 했다. */
export interface Updated {
  to: string;
  reload: boolean;
}

export type Role = "staff" | "manager";

/** 누가 쓰는 PC인지. managers는 고른 책임자만. */
export type PcKind = "main" | "shared" | "managers";
export const PC_KIND_LABEL: Record<PcKind, string> = { main: "메인 PC", shared: "여러 직원이 쓰는 PC", managers: "책임자만 쓰는 PC" };

/** 지금 이 PC. */
export interface ThisPc {
  id: number;
  kind: PcKind;
  name: string;
  /** 책임자가 이 PC를 중지할 때마다 커진다. 등록할 때의 답에는 없다. */
  epoch?: number;
}
export interface PinSession {
  id: number;
  /** 책임자가 준 임시 PIN이라 바꾸기 전에는 안쪽을 열지 않는다. */
  mustChange: boolean;
  /** 손대지 않으면 잠기는 시간. */
  idleMs: number;
}
/** 직원을 고르고 PIN을 넣은 뒤. */
export interface ActiveMe {
  state: "ok";
  user: { id: number; displayName: string; role: Role; status: "active" | "disabled" };
  device: ThisPc;
  pin: PinSession;
  web?: string[];
  updated?: Updated;
  /** 업데이트한 뒤 아직 보지 않은 바뀐 점이 있다. */
  news?: boolean;
}
/** 쓸 수 있는 PC의 상태. 등록 안 됐거나 멈춘 PC는 여기까지 오지 못한다(deviceSession.ts). */
export type Me = ActiveMe | { state: "pin_required"; user: null; device: ThisPc; pin: null; web?: string[]; updated?: Updated };

export const meKey = ["me"] as const;

export const meQuery = { queryKey: meKey, queryFn: () => limited((signal) => api.get<Me>("/api/me", signal, screenHeader())) };

export function useMe() {
  return useQuery({
    ...meQuery,
    // 쓰는 중에도 1분마다, 그리고 창으로 돌아올 때마다 확인한다. 책임자가 이 PC를 중지했는데
    // 아무것도 누르지 않으면 앞사람 정보가 화면에 남기 때문이다.
    refetchInterval: (q) => (q.state.data && q.state.data.state !== "ok" ? 30_000 : 60_000),
    refetchOnWindowFocus: "always",
  });
}

export const displayNameOf = (me: ActiveMe): string => me.user.displayName.trim() || "이름 없음";

export const ROLE_LABEL: Record<Role, string> = { staff: "담당자", manager: "책임자" };

// ── 내가 보낸 승인 요청 ──

const myApprovalsKey = ["me", "approvals"] as const;

/** 내가 보낸 승인 요청(최근 100건). 처리 결과·처리한 사람·거부 사유가 함께 온다. */
export function useMyApprovals() {
  return useQuery({
    queryKey: myApprovalsKey,
    queryFn: () => api.get<{ approvals: Approval[] }>("/api/me/approvals").then((r) => r.approvals),
    // 책임자가 처리한 결과를 1분 안에, 이 창으로 돌아올 때는 바로 보여 준다.
    refetchInterval: 60_000,
    refetchOnWindowFocus: "always",
  });
}

/** 목록에 없는 내 요청 하나(최근 100건보다 오래된 것). id가 null이면 묻지 않는다. */
export function useMyApproval(id: number | null) {
  return useQuery({
    queryKey: [...myApprovalsKey, "one", id],
    // 없다고 확인된 것(404)은 실패가 아니라 null로 남긴다. 앞서 읽은 내용을 지우고, 다음에 잠깐 못 읽어도 되살아나지 않는다.
    queryFn: () =>
      api
        .get<{ approval: Approval }>(`/api/me/approvals/${id}`)
        .then((r): Approval | null => r.approval)
        .catch((err: unknown) => {
          if (err instanceof ApiError && err.status === 404) return null;
          throw err;
        }),
    enabled: id !== null,
    retry: false,
  });
}

/**
 * 처리된(승인·거부) 요청을 열어 봤다고 알린다. 그 요청의 내 알림이 확인 처리된다.
 * 보는 데 꼭 필요한 일이 아니라, 실패해도 화면에 알리지 않는다.
 */
export async function markApprovalSeen(qc: QueryClient, id: number): Promise<void> {
  try {
    await api.post(`/api/me/approvals/${id}/seen`);
  } catch {
    return;
  }
  void qc.invalidateQueries({ queryKey: ["me", "notifications"] });
}

export function useCancelMyApproval() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.post<{ approval: Approval }>(`/api/me/approvals/${id}/cancel`),
    // 실패해도 목록을 새로 받는다(그사이 책임자가 처리했을 수 있음).
    onSettled: () => qc.invalidateQueries({ queryKey: myApprovalsKey }),
  });
}

// ── 직원 고르기와 PIN ──

export interface PinStaff {
  id: number;
  name: string;
  role: Role;
  locked: boolean;
}

export const pinStaffKey = ["pin", "staff"] as const;

/** 이 PC에서 고를 수 있는 직원. 책임자만 쓰는 PC면 고른 책임자. */
export const pinStaffQuery = { queryKey: pinStaffKey, queryFn: () => api.get<{ staff: PinStaff[] }>("/api/pin/staff").then((r) => r.staff) };
/** 직원 고르기를 띄워 둔 PC에도 바뀐 이름, 새 직원, 삭제한 직원이 저절로 보이게 1분마다 다시 받는다. */
export const usePinStaff = () => useQuery({ ...pinStaffQuery, refetchInterval: 60_000 });

// 답이 오지 않아도 문 앞에서 멈춰 서지 않게 끊는다. 잠금은 끝내지 못해도 화면은 가려져 있고, 다음 직원이 들어오면 세션이 바뀐다.
const door = <T = { ok: true }>(path: string, body?: unknown) => limited((signal) => api.post<T>(path, body, signal));
/** sessionId: 방금 연 세션. */
export const pinLogin = (userId: number, pin: string) => door<{ ok: true; sessionId: number }>("/api/pin/login", { userId, pin });
/** sessionId: 잠그는 그 세션. 늦게 닿아도 그사이 다른 탭에서 들어온 직원의 세션은 끝내지 않는다. */
export const pinLock = (sessionId: number | undefined) => door("/api/pin/lock", { sessionId });
export const pinActivity = () => door("/api/pin/activity");
export const changeMyPin = (current: string, next: string) => api.post<{ ok: true }>("/api/me/pin", { current, next });

/** 같은 숫자 반복이나 이어지는 숫자는 서버도 막는다. 미리 알려 주려고 같은 규칙을 둔다. */
export function weakPinReason(pin: string): string | null {
  if (!/^\d{6}$/.test(pin)) return "PIN은 숫자 6자리예요.";
  const d = [...pin].map(Number);
  if (d.every((x) => x === d[0])) return "같은 숫자만 쓴 PIN은 쓸 수 없어요.";
  const steps = d.slice(1).map((x, i) => x - d[i]!);
  if (steps.every((s) => s === 1) || steps.every((s) => s === -1)) return "123456처럼 이어지는 숫자는 쓸 수 없어요.";
  return null;
}
