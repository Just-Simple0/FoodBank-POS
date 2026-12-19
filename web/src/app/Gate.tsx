import { useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import { ApiError } from "../api/client";
import { meKey, useMe, type Me } from "../api/me";
import { Spinner } from "../components/Button";
import { ErrorScreen } from "./ErrorScreen";
import { usePinLocked } from "./pinLocal";
import { PinChangeScreen, PinIdleLock, PinPickScreen } from "./PinScreens";
import { AccessStateScreen } from "./StateScreen";

type ActiveMe = Me & { state: "ok"; device: NonNullable<Me["device"]> };

const MeContext = createContext<ActiveMe | null>(null);

/** 승인되고 등록된 기기만 안쪽 화면을 본다. 그 밖에는 상태 안내 화면. */
export function Gate({ children }: { children: ReactNode }) {
  const me = useMe();
  const qc = useQueryClient();
  const data = me.data;
  const identity = data && data.state === "ok" && data.device ? `${data.user.id}:${data.device.id}` : null;
  // 이 브라우저에서 잠근 세션이면, 서버가 아직 세션을 끝냈다고 알려 주지 않았어도 직원 고르기로 가린다.
  const pinLocked = usePinLocked(data?.state === "ok" ? data.pin?.id : undefined);
  // 안쪽 화면을 마지막으로 보여 준 사람(계정:기기). 기기의 Tailscale 로그인이 바뀌어 다른 사람이 되면
  // 앞사람이 받아 둔 목록(기기 등)이 캐시에서 잠깐이라도 보이지 않게, 내 상태만 남기고 비운 뒤 새로 그린다.
  const [shown, setShown] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (!identity || identity === shown) return;
    if (shown !== null) {
      const meHash = JSON.stringify(meKey);
      qc.removeQueries({ predicate: (q) => q.queryHash !== meHash });
      qc.getMutationCache().clear();
    }
    setShown(identity);
  }, [identity, shown, qc]);

  if (me.isPending) return <Checking />;
  // 다시 확인하다 연결이 잠깐 끊기거나 서버 오류가 난 것은 화면을 바꾸지 않는다(이전 결과로 계속).
  // 신원 오류(4xx)는 다른 사람이 같은 기기를 쓰게 됐을 수도 있으니 바로 안내 화면으로.
  const identityError = me.error instanceof ApiError && me.error.status >= 400 && me.error.status < 500;
  if (!data || identityError) {
    return <ErrorScreen error={me.error} onRetry={() => void me.refetch()} retrying={me.isFetching} />;
  }
  if (data.state === "pin_required" || (data.state === "ok" && pinLocked)) return <PinPickScreen me={data} />;
  if (data.state !== "ok" || !data.device) {
    return <AccessStateScreen me={data} onRetry={() => void me.refetch()} retrying={me.isFetching} />;
  }
  // 사람이 바뀐 직후 한 번은 캐시를 비우기 전이라 안쪽을 그리지 않는다(그리기 전에 비워진다).
  if (identity !== shown) return <Checking />;
  // 공용 기기에서 고른 직원으로 쓰는 중: 손대지 않으면 잠그고, 임시 PIN이면 바꾸기 전에는 안쪽을 열지 않는다.
  const pin = data.pin;
  return (
    <MeContext.Provider key={identity} value={data as ActiveMe}>
      {pin && <PinIdleLock sessionId={pin.id} idleMs={pin.idleMs} />}
      {pin?.mustChange ? <PinChangeScreen me={data} /> : children}
    </MeContext.Provider>
  );
}

function Checking() {
  return (
    <div className="flex min-h-dvh items-center justify-center text-ink-soft" role="status">
      <Spinner className="mr-2" />
      <span>접속한 기기를 확인하고 있어요…</span>
    </div>
  );
}

/** Gate 안에서만 쓴다. */
export function useActiveMe(): ActiveMe {
  const me = useContext(MeContext);
  if (!me) throw new Error("useActiveMe는 Gate 안에서만 쓸 수 있어요.");
  return me;
}
