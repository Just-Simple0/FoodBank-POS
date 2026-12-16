import { useQuery } from "@tanstack/react-query";
import { api } from "./client";

export interface Notification {
  id: number;
  kind: string;
  detail: Record<string, unknown>;
  createdAt: string;
  resolvedBy: number | null;
  resolvedAt: string | null;
}

/** 관리직 메뉴 옆에 띄울 확인 안 한 알림 수. 1분마다, 창으로 돌아올 때마다 다시 센다. */
export function useOpenNotificationCount(enabled: boolean) {
  return useQuery({
    queryKey: ["admin", "notifications", "open"],
    queryFn: () => api.get<{ notifications: Notification[] }>("/api/admin/notifications?open=1"),
    select: (r) => r.notifications.length,
    enabled,
    refetchInterval: 60_000,
  });
}
