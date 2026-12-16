import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { ApiError, shouldRetry } from "../api/client";
import { meKey } from "../api/me";

/** 쓰는 중에 계정·기기 상태나 역할이 바뀌면(관리직이 해제 등) API가 이 코드로 막는다. 그러면 내 상태를 다시 받아 안내 화면으로. */
const ACCESS_CODES = new Set(["PENDING_USER", "DISABLED", "DEVICE_LIMIT", "DEVICE_CONFLICT", "DEVICE_BLOCKED", "MANAGER_ONLY"]);

export function createQueryClient() {
  let qc: QueryClient;
  const onError = (err: unknown) => {
    if (err instanceof ApiError && ACCESS_CODES.has(err.code)) void qc.invalidateQueries({ queryKey: meKey, exact: true });
  };
  qc = new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    defaultOptions: {
      queries: { retry: shouldRetry, staleTime: 30_000 },
      mutations: { retry: false },
    },
  });
  return qc;
}
