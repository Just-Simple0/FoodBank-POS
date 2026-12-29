import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { ApiError, shouldRetry } from "../api/client";
import { meKey } from "../api/me";

/**
 * 쓰는 중에 PIN 세션이 끝나거나, 다른 탭에서 다른 직원이 들어왔거나, 역할이 바뀌면 API가 이 코드로 막는다. 그러면 내 상태를 다시 받아 맞는 화면으로 바꾼다.
 * 등록이 풀리거나 멈춘 PC는 기기 세션을 새로 받다가 안다(api/deviceSession.ts).
 */
const ACCESS_CODES = new Set(["DEVICE_SESSION", "MANAGER_ONLY", "PIN_REQUIRED", "PIN_CHANGE_REQUIRED", "OTHER_STAFF"]);

/** recheck: 내 상태를 다시 받는 일. 직원마다 두는 자료(app/desk.ts)에서는 바깥의 것을 다시 받는다. 안 주면 이 안의 내 상태를 다시 받는다. */
export function createQueryClient(recheck?: () => void) {
  let qc: QueryClient;
  const recheckMe = (err: unknown) => {
    if (!(err instanceof ApiError) || !ACCESS_CODES.has(err.code)) return;
    if (recheck) recheck();
    else void qc.invalidateQueries({ queryKey: meKey, exact: true });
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
