import { createContext, useContext, type ReactNode } from "react";
import { ApiError } from "../api/client";
import { useMe, type Me } from "../api/me";
import { Spinner } from "../components/Button";
import { ErrorScreen } from "./ErrorScreen";
import { AccessStateScreen } from "./StateScreen";

type ActiveMe = Me & { state: "ok"; device: NonNullable<Me["device"]> };

const MeContext = createContext<ActiveMe | null>(null);

/** 승인되고 등록된 기기만 안쪽 화면을 본다. 그 밖에는 상태 안내 화면. */
export function Gate({ children }: { children: ReactNode }) {
  const me = useMe();

  if (me.isPending) {
    return (
      <div className="flex min-h-dvh items-center justify-center text-ink-soft" role="status">
        <Spinner className="mr-2" />
        <span>접속한 기기를 확인하고 있어요…</span>
      </div>
    );
  }
  // 다시 확인하다 연결이 잠깐 끊기거나 서버 오류가 난 것은 화면을 바꾸지 않는다(이전 결과로 계속).
  // 신원 오류(4xx)는 다른 사람이 같은 기기를 쓰게 됐을 수도 있으니 바로 안내 화면으로.
  const data = me.data;
  const identityError = me.error instanceof ApiError && me.error.status >= 400 && me.error.status < 500;
  if (!data || identityError) {
    return <ErrorScreen error={me.error} onRetry={() => void me.refetch()} retrying={me.isFetching} />;
  }
  if (data.state !== "ok" || !data.device) {
    return <AccessStateScreen me={data} onRetry={() => void me.refetch()} retrying={me.isFetching} />;
  }
  return <MeContext.Provider value={data as ActiveMe}>{children}</MeContext.Provider>;
}

/** Gate 안에서만 쓴다. */
export function useActiveMe(): ActiveMe {
  const me = useContext(MeContext);
  if (!me) throw new Error("useActiveMe는 Gate 안에서만 쓸 수 있어요.");
  return me;
}
