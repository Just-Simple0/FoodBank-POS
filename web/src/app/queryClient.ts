import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { ApiError, shouldRetry } from "../api/client";
import { meKey } from "../api/me";

/**
 * 쓰는 중에 계정·기기 상태나 역할이 바뀌거나(관리직이 해제 등), 기기의 Tailscale 로그인이 바뀌면 API가 이 코드로 막는다.
 * 그러면 내 상태를 다시 받아 안내 화면으로 바꾼다.
 */
export const ACCESS_CODES = new Set([
  "PENDING_USER",
  "DISABLED",
  "DEVICE_LIMIT",
  "DEVICE_CONFLICT",
  "DEVICE_BLOCKED",
  "MANAGER_ONLY",
  "IDENTITY_MISMATCH",
  "TAGGED_DEVICE",
  "NO_IDENTITY",
  "UNKNOWN_DEVICE",
  "NOT_TAILNET",
  "NOT_VIA_SERVE",
  "NO_CLIENT_IP",
  "PIN_REQUIRED",
  "PIN_CHANGE_REQUIRED",
]);

export function createQueryClient() {
  let qc: QueryClient;
  const recheckMe = (err: unknown) => {
    if (err instanceof ApiError && ACCESS_CODES.has(err.code)) void qc.invalidateQueries({ queryKey: meKey, exact: true });
  };
  qc = new QueryClient({
    queryCache: new QueryCache({
      // 내 상태 조회 자체의 실패로 다시 부르면 끝없이 돈다.
      onError: (err, query) => {
        if (query.queryHash !== JSON.stringify(meKey)) recheckMe(err);
      },
    }),
    mutationCache: new MutationCache({ onError: recheckMe }),
    defaultOptions: {
      queries: { retry: shouldRetry, staleTime: 30_000 },
      mutations: { retry: false },
    },
  });
  return qc;
}
