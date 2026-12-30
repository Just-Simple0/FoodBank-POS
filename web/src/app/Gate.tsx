import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ApiError, onConnectionLost } from "../api/client";
import { meKey, pinStaffKey, pinStaffQuery, useMe } from "../api/me";
import { todayKst } from "../lib/format";
import { screenChanged } from "../api/screen";
import { onUnsavedChange } from "../lib/useUnloadAsk";
import { MeClientContext } from "./activeMe";
import { forgetRenewed, startedHere, useAutoRenew } from "./autoRenew";
import { Desks, type OpenDesk } from "./desk";
import { DeskView } from "./DeskView";
import { ErrorScreen } from "./ErrorScreen";
import { useNoHeldPress } from "./heldKeys";
import { isOldScreen, OldScreenContext } from "./oldScreen";
import { PinIdleLock } from "./PinIdleLock";
import { canPinLogin, usePinLocked, usePinUnsure } from "./pinLocal";
import { PinChangeScreen, PinPickScreen } from "./PinScreens";
import { Checking } from "./StateScreen";

export { useActiveMe } from "./activeMe";

/** 끊긴 요청이 잇달아 와도 내 상태는 이만큼에 한 번만 다시 묻는다. */
const RECHECK_MS = 5_000;
/** 하루가 바뀌었는지 보는 간격. */
const DAY_CHECK_MS = 60_000;
/** 적다 만 것이 생기거나 없어진 것을 이만큼 모아 한 번에 알린다. */
const TELL_MS = 500;

/**
 * 직원을 고르고 PIN을 넣어야 안쪽 화면을 본다. 이 PC를 쓸 수 있는지는 바깥의 DeviceDoor가 본다.
 * 안쪽 화면은 직원마다 따로 둔다(app/desk.ts). 잠그면 보던 화면을 이 탭의 메모리에 치워 두고,
 * 같은 직원이 이 탭으로 돌아오면 그대로 다시 놓는다. 그 밖에 PIN으로 막 들어온 것이면 주소와 상관없이 오늘에서 시작한다.
 * PC가 중지되거나 등록이 풀리면 DeviceDoor가 이 문째 걷어 내므로 치워 둔 것도 모두 버려진다.
 */
export function Gate({ openDesk }: { openDesk: OpenDesk }) {
  useNoHeldPress();
  const me = useMe();
  const qc = useQueryClient();
  const data = me.data;
  const web = data?.web;
  const old = useMemo(() => isOldScreen(web), [web]);
  useEffect(() => {
    if (web && !old) forgetRenewed();
  }, [web, old]);
  // 책임자가 업데이트하기 전에 볼 수 있게, 적다 만 것이 생기거나 없어지면 1분을 기다리지 않고 알린다(내 상태를 물을 때 함께 간다).
  useEffect(() => {
    let timer = 0;
    const off = onUnsavedChange(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => screenChanged() && void qc.invalidateQueries({ queryKey: meKey, exact: true }), TELL_MS);
    });
    return () => {
      window.clearTimeout(timer);
      off();
    };
  }, [qc]);
  // 이 브라우저에서 잠근 세션이면, 서버가 아직 세션을 끝냈다고 알려 주지 않았어도 직원 고르기로 가린다.
  const pinLocked = usePinLocked(data?.pin?.id);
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
  // 다시 확인하다 연결이 잠깐 끊기거나 서버 오류가 난 것은 화면을 바꾸지 않는다(이전 결과로 계속).
  // 막힌 것(4xx)은 이 PC를 더 쓸 수 없게 된 것이니 바로 안내 화면으로.
  const refused = me.error instanceof ApiError && me.error.status >= 400 && me.error.status < 500;

  const usable = !refused && data?.state === "ok" && !pinLocked && !held ? data : null;
  /** 안쪽 화면을 볼 사람. 임시 PIN이면 바꾸기 전에는 열지 않는다. */
  const inside = usable && !usable.pin.mustChange ? usable : null;
  // 중지했다 재연결한 PC는 번호가 같아도 새로 시작한다. 그사이 이 탭이 묻지 않았어도(잠든 컴퓨터) 중지한 횟수로 안다.
  const pc = data && `${data.device.id}.${data.device.epoch ?? 0}`;
  const key = inside && `${inside.user.id}:${pc}`;

  const [desks] = useState(() => new Desks(openDesk));
  const list = useSyncExternalStore(desks.subscribe, desks.snapshot);
  /** 문(직원 고르기, 임시 PIN 바꾸기)을 거쳐 들어오는지. 새로 고침이나 새 탭은 아니다. */
  const atDoor = useRef(false);
  const role = inside?.user.role;
  useLayoutEffect(() => {
    if (pc === undefined) return;
    desks.keep((d) => d.key.endsWith(`:${pc}`));
    if (key && inside && role) {
      const desk = desks.snapshot().find((d) => d.key === key);
      // 쓰는 중에 역할만 바뀐 것이면 보던 화면을 그대로 둔다. 문을 거쳐 돌아온 때만 옛 역할의 것을 버린다.
      if (desk && !atDoor.current) desk.role = role;
      else {
        const recheckMe = () => void qc.invalidateQueries({ queryKey: meKey, exact: true });
        desks.use({ key, userId: inside.user.id, role }, atDoor.current ? "today" : "here", recheckMe);
      }
      atDoor.current = false;
    } else if (!refused) {
      atDoor.current = true;
      // 치워 둔 것이 있으면 그사이 쓸 수 없게 된 직원이 있는지 새로 본다.
      if (desks.snapshot().length) void qc.invalidateQueries({ queryKey: pinStaffKey });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.state, key, role, pc, refused, desks, qc]);

  // 하루가 바뀌면 치워 둔 것을 버린다(지금 쓰는 것은 그대로).
  useEffect(() => {
    const t = window.setInterval(() => desks.keep((d) => d.key === key || d.day === todayKst()), DAY_CHECK_MS);
    return () => window.clearInterval(t);
  }, [desks, key]);
  useEffect(() => () => desks.keep(() => false), [desks]);

  // 업데이트한 뒤의 옛 화면이 스스로 새로 고칠지: 모든 PC를 새로 고치기로 했거나, 이 창에서 업데이트를 눌렀다.
  // 서버에 닿지 않을 때 새로 고치면 브라우저의 오류 화면만 남으므로 다시 닿을 때까지 기다린다.
  const renewable = old && !me.isError ? (web ?? null) : null;
  const renewing = renewable !== null && !!data?.updated && (data.updated.reload || startedHere(data.updated.to));
  const nothingAway = useAutoRenew(renewing ? renewable : null, !usable, () => list.some((d) => d.owed));

  const ready = key !== null && list.some((d) => d.key === key);
  let door: ReactNode = null;
  if (me.isPending) door = <Checking />;
  else if (!data || refused) door = <ErrorScreen error={me.error} onRetry={() => me.refetch()} retrying={me.isFetching} />;
  // 사용이 중지됐거나 PIN이 없어진 직원의 책상은 버린다.
  else if (!usable) door = <PinPickScreen pc={data.device} blocked={blocked} onStaff={(ids) => desks.keep((d) => ids.includes(d.userId))} renew={!list.length || nothingAway ? renewable : null} />;
  else if (!inside) door = <PinChangeScreen me={usable} />;
  // 책상을 놓기 바로 전 한 번. 그리기 전에 놓인다.
  else if (!ready) door = <Checking pc={data.device} />;

  return (
    <MeClientContext value={qc}>
      {door}
      <OldScreenContext value={old}>
        {list.map((d) => (
          <DeskView key={d.key} desk={d} open={d.key === key} me={d.key === key ? inside : null} />
        ))}
      </OldScreenContext>
      {/* 손대지 않으면 잠근다. 임시 PIN을 바꾸는 화면에서도 같다. */}
      {usable && <PinIdleLock key={usable.pin.id} sessionId={usable.pin.id} idleMs={usable.pin.idleMs} />}
    </MeClientContext>
  );
}
