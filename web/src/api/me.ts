import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./client";

export type AccessState = "ok" | "pending_user" | "disabled" | "device_limit" | "device_conflict" | "device_blocked";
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
    login: string;
    displayName: string | null;
    role: Role;
    status: "pending" | "active" | "disabled";
  };
  device: Device | null;
  maxDevices: number;
  activeDevices?: number;
}

export const meKey = ["me"] as const;

export function useMe() {
  return useQuery({
    queryKey: meKey,
    queryFn: () => api.get<Me>("/api/me"),
    // 승인을 기다리는 동안은 30초마다 다시 확인해, 승인되면 화면이 저절로 바뀐다.
    refetchInterval: (q) => (q.state.data && q.state.data.state !== "ok" ? 30_000 : false),
  });
}

export const myDevicesKey = ["me", "devices"] as const;

export function useMyDevices() {
  return useQuery({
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
  return me.user.displayName?.trim() || me.user.login;
}

export const ROLE_LABEL: Record<Role, string> = { staff: "사무직", manager: "관리직" };
