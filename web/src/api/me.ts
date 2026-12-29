import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { Approval } from "./admin";
import { api, ApiError } from "./client";

export type AccessState = "ok" | "pending_user" | "disabled" | "device_limit" | "device_conflict" | "device_blocked" | "pin_required";
export type Role = "staff" | "manager";

export interface Device {
  id: number;
  name: string;
  os: string;
  status: "pending" | "active" | "revoked";
  firstSeen: string;
  lastSeen: string;
  revokedAt: string | null;
  blocked: boolean;
  current?: boolean;
}

export interface Me {
  state: AccessState;
  user: {
    id: number;
    /** Tailscale 로그인. 사무실 PC 전용 직원은 Tailscale 계정이 없어 null. */
    login: string | null;
    /** 책임자가 이름과 임시 PIN으로 만든, 사무실 PC에서만 쓰는 직원. */
    mainPcOnly: boolean;
    displayName: string | null;
    role: Role;
    status: "pending" | "active" | "disabled";
    /** 책임자에게 PIN을 받았는지(내 정보에서 바꿀 수 있음). */
    pinSet: boolean;
  };
  /** ok와 pin_required일 때 이 기기. */
  device: Device | null;
  /** 이 기기의 이름. 막힌 상태(device가 null)에서도 온다. */
  deviceName?: string | null;
  /** 공용 계정의 기기(사무실 PC)면 true. pin_required면 user는 공용 계정이다. */
  shared: boolean;
  /** 사무실 PC에서 고른 직원으로 쓰는 중이면 그 세션. */
  pin: { id: number; mustChange: boolean; idleMs: number } | null;
  maxDevices: number;
  activeDevices?: number;
}

export const meKey = ["me"] as const;

export function useMe() {
  return useQuery({
    queryKey: meKey,
    queryFn: () => api.get<Me>("/api/me"),
    // 승인을 기다리는 동안은 30초마다 다시 확인해, 승인되면 화면이 저절로 바뀐다.
    // 쓰는 중에도 1분마다, 그리고 창으로 돌아올 때마다 확인한다. 기기의 Tailscale 로그인이 바뀌거나
    // 책임자가 기기를 해제했는데 아무것도 누르지 않으면 앞사람 정보가 화면에 남기 때문이다.
    refetchInterval: (q) => (q.state.data && q.state.data.state !== "ok" ? 30_000 : 60_000),
    refetchOnWindowFocus: "always",
  });
}

export const myDevicesKey = ["me", "devices"] as const;

/** 사무실 PC에서만 쓰는 직원은 기기가 없어 부르지 않는다. */
export function useMyDevices(enabled = true) {
  return useQuery({
    enabled,
    queryKey: myDevicesKey,
    queryFn: () => api.get<{ devices: Device[] }>("/api/me/devices").then((r) => r.devices),
  });
}

export function useRevokeMyDevice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.post<{ device: Device }>(`/api/me/devices/${id}/revoke`),
    // 실패해도 목록을 새로 받는다(다른 곳에서 이미 해제됐을 수 있음).
    onSettled: () => qc.invalidateQueries({ queryKey: myDevicesKey }),
  });
}

export function displayNameOf(me: Me): string {
  return me.user.displayName?.trim() || me.user.login || "이름 없음";
}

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

// ── 사무실 PC(공용 계정의 기기): 직원 고르기와 PIN ──

export interface PinStaff {
  id: number;
  name: string;
  role: Role;
  locked: boolean;
}

export const pinStaffKey = ["pin", "staff"] as const;

export function usePinStaff(enabled: boolean) {
  return useQuery({
    queryKey: pinStaffKey,
    queryFn: () => api.get<{ staff: PinStaff[] }>("/api/pin/staff").then((r) => r.staff),
    enabled,
  });
}

export const pinLogin = (userId: number, pin: string) => api.post<{ ok: true }>("/api/pin/login", { userId, pin });
export const pinLock = () => api.post<{ ok: true }>("/api/pin/lock");
export const pinActivity = () => api.post<{ ok: true }>("/api/pin/activity");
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
