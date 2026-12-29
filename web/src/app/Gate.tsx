import { useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { ApiError, onConnectionLost } from "../api/client";
import { meKey, pinStaffQuery, useMe, type ActiveMe } from "../api/me";
import { ErrorScreen } from "./ErrorScreen";
import { useNoHeldPress } from "./heldKeys";
import { canPinLogin, usePinLocked, usePinUnsure } from "./pinLocal";
import { PinChangeScreen, PinIdleLock, PinPickScreen } from "./PinScreens";
import { Checking } from "./StateScreen";

const MeContext = createContext<ActiveMe | null>(null);

/** 끊긴 요청이 잇달아 와도 내 상태는 이만큼에 한 번만 다시 묻는다. */
const RECHECK_MS = 5_000;

/** 직원을 고르고 PIN을 넣어야 안쪽 화면을 본다. 이 PC를 쓸 수 있는지는 바깥의 DeviceDoor가 본다. */
export function Gate({ children }: { children: ReactNode }) {
  useNoHeldPress();
  const me = useMe();
  const qc = useQueryClient();
  const data = me.data;
  const identity = data?.state === "ok" ? `${data.user.id}:${data.device.id}` : null;
  // 이 브라우저에서 잠근 세션이면, 서버가 아직 세션을 끝냈다고 알려 주지 않았어도 직원 고르기로 가린다.
  const pinLocked = usePinLocked(data?.state === "ok" ? data.pin?.id : undefined);
  // 로그인을 보낸 뒤 누구의 세션인지 확인하기 전에는 새로 열지 않는다. 이미 열어 둔 세션이면 그대로 쓴다.
  const unsure = usePinUnsure();
  const [openedId, setOpenedId] = useState<number | null>(null);
  const sessionId = data?.state === "ok" && !pinLocked ? data.pin.id : null;
  const opening = sessionId !== null && sessionId !== openedId;
  // 탭끼리 확인을 나눌 수 없는 브라우저면 이미 있던 세션으로도 새로 열지 않는다.
  const blocked = opening && !canPinLogin();
  const held = blocked || (opening && unsure);
  const openId = held ? null : sessionId;
  if (openId !== openedId) setOpenedId(openId);
  // 직원을 고르기 전이면 곧 필요한 직원 목록을 내 상태와 나란히 받는다. 차례로 받으면 밖에서 열 때 한 번 더 기다린다.
  useEffect(() => {
    void qc.prefetchQuery(pinStaffQuery);
  }, [qc]);
  // 요청이 끊겼으면 책임자가 이 PC를 중지해서일 수 있다. 1분을 기다리지 않고 바로 확인한다.
  useEffect(() => {
    let last = -RECHECK_MS;
    return onConnectionLost(() => {
      if (performance.now() - last < RECHECK_MS) return;
      last = performance.now();
      void qc.invalidateQueries({ queryKey: meKey, exact: true });
    });
  }, [qc]);
  // 안쪽 화면을 마지막으로 보여 준 사람(직원:PC). 다른 직원이 들어오면
  // 앞사람이 받아 둔 목록이 캐시에서 잠깐이라도 보이지 않게, 내 상태만 남기고 비운 뒤 새로 그린다.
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
  // 막힌 것(4xx)은 이 PC를 더 쓸 수 없게 된 것이니 바로 안내 화면으로.
  const refused = me.error instanceof ApiError && me.error.status >= 400 && me.error.status < 500;
  if (!data || refused) {
    return <ErrorScreen error={me.error} onRetry={() => me.refetch()} retrying={me.isFetching} />;
  }
  if (data.state === "pin_required" || pinLocked || held) {
    return <PinPickScreen pc={data.device} blocked={blocked} lastUserId={shown === null ? null : Number(shown.split(":")[0])} />;
  }
  // 사람이 바뀐 직후 한 번은 캐시를 비우기 전이라 안쪽을 그리지 않는다(그리기 전에 비워진다).
  if (identity !== shown) return <Checking pc={data.device} />;
  // 손대지 않으면 잠그고, 임시 PIN이면 바꾸기 전에는 안쪽을 열지 않는다.
  const pin = data.pin;
  return (
    <MeContext.Provider key={identity} value={data}>
      <PinIdleLock sessionId={pin.id} idleMs={pin.idleMs} />
      {pin.mustChange ? <PinChangeScreen me={data} /> : children}
    </MeContext.Provider>
  );
}

/** Gate 안에서만 쓴다. */
export function useActiveMe(): ActiveMe {
  const me = useContext(MeContext);
  if (!me) throw new Error("useActiveMe는 Gate 안에서만 쓸 수 있어요.");
  return me;
}
