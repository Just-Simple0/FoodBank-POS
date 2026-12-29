import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiError } from "../api/client";
import { meKey, pinActivity } from "../api/me";
import { Icon } from "../components/Icon";
import { DUR, leaveBehind } from "../lib/motion";
import { rem } from "../lib/textSize";
import { useMeClient } from "./activeMe";
import { onPinActivity, sharedPinActivity, sharePinActivity } from "./pinLocal";
import { useLockNow } from "./PinScreens";

/** 손을 댄 것으로 보는 입력. 마우스를 움직여도 쓰는 중으로 본다. */
const INPUT_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;
/** 잠기기 이만큼 전부터만 알린다(심플의 결정). 그 전에는 아무 숫자도 보이지 않는다. */
const WARN_MS = 30_000;
/**
 * 서버에 '쓰는 중'을 알리는 간격. 서버는 읽기 요청으로는 잠금 시간을 늘리지 않는다.
 * 그사이의 입력은 다음 때에 모아 알리므로, 서버가 아는 시각은 마지막 입력보다 30초 넘게 늦지 않다.
 */
const PING_MS = 30_000;
/** 알리지 못했으면 다시 알리는 간격. */
const RETRY_MS = 3_000;
/** 다른 탭에 '손댔음'을 적는 최소 간격. */
const SHARE_MS = 1_000;
/** 남은 시간을 보는 간격. 세는 동안에는 숫자를 건너뛰지 않게 자주 본다. */
const CHECK_MS = 1_000;
const COUNT_CHECK_MS = 200;

/**
 * 공용 기기에서 고른 직원으로 쓰는 동안: 손대지 않은 시간이 idleMs를 넘으면 잠근다. 마지막 30초에는 화면 위쪽에 남은 초를 보인다.
 * 손댄 시각은 같은 세션을 쓰는 탭끼리 나누므로, 한 탭에서 손대면 다른 탭의 예고도 사라지고 혼자 잠기지도 않는다.
 * 서버도 같은 시간으로 세션을 끝내므로, 이 화면이 멈춰 있어도 다음 요청은 막힌다.
 */
export function PinIdleLock({ sessionId, idleMs }: { sessionId: number; idleMs: number }) {
  const lockNow = useLockNow();
  const meClient = useMeClient();
  const latest = useRef({ lockNow, meClient });
  latest.current = { lockNow, meClient };
  /** 남은 초. 예고할 때가 아니면 null. */
  const [left, setLeft] = useState<number | null>(null);
  /** 화면 읽기에 알릴 초. 예고가 뜬 때의 수로 두고 줄어들어도 바꾸지 않는다(뒤에 있다 온 탭에서는 30보다 작다). */
  const spoken = useRef<number | null>(null);
  spoken.current = left === null ? null : (spoken.current ?? left);

  useEffect(() => {
    const start = Date.now();
    // 새로 고쳤거나 다시 그려져도 마지막 입력부터 센다. 이 세션의 기록이 아직 없으면 지금부터 세고 적어 둔다.
    const before = sharedPinActivity(sessionId);
    let lastInput = before || start;
    if (!before) sharePinActivity(sessionId, start);
    let lastShare = lastInput;
    // 새로 고치면서 못 알린 입력이 있을 수 있다.
    let untold = before > 0 && start - before < PING_MS;
    // 막 들어왔으면 들어온 것으로 서버도 알고 있다. 첫 입력부터 요청을 더하지 않는다(중계를 거치면 0.2초가 넘는다).
    let nextPing = before ? 0 : start + PING_MS;
    let telling = false;
    let warning = false;
    let locked = false;
    let place: { x: number; y: number } | null = null;

    const share = () => {
      lastShare = lastInput;
      sharePinActivity(sessionId, lastInput);
    };
    const tell = () => {
      if (telling) return;
      telling = true;
      untold = false;
      nextPing = Date.now() + PING_MS;
      pinActivity()
        .catch((err: unknown) => {
          if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
            // 세션이 이미 끝났다(책임자가 임시 PIN을 다시 줌 등). 적던 것이 막히기 전에 직원 고르기로 간다.
            void latest.current.meClient.invalidateQueries({ queryKey: meKey, exact: true });
            return;
          }
          untold = true;
          nextPing = Date.now() + RETRY_MS;
        })
        .finally(() => (telling = false));
    };
    const lock = () => {
      if (locked) return;
      locked = true;
      setLeft(null);
      void latest.current.lockNow(sessionId);
    };

    /** 잠길 때까지 남은 시간. 다른 탭에서 손댄 것도 본다. */
    const rest = (now: number) => {
      lastInput = Math.max(lastInput, sharedPinActivity(sessionId));
      if (lastInput > now) {
        // PC의 시계가 뒤로 갔다. 앞날의 시각으로 세면 잠기지 않으므로 지금부터 다시 센다.
        lastInput = now;
        share();
      }
      return lastInput + idleMs - now;
    };
    let timer = 0;
    let every = 0;
    const checkEvery = (ms: number) => {
      if (every === ms) return;
      every = ms;
      window.clearInterval(timer);
      timer = window.setInterval(check, ms);
    };
    function check() {
      if (locked) return;
      const now = Date.now();
      const own = lastInput;
      const ms = rest(now);
      if (ms <= 0) return lock();
      warning = ms <= WARN_MS;
      setLeft(warning ? Math.ceil(ms / 1000) : null);
      checkEvery(warning ? COUNT_CHECK_MS : CHECK_MS);
      if (own > lastShare) share();
      if (untold && now >= nextPing) tell();
    }

    const onInput = (e: Event) => {
      if (locked) return;
      if (e.type === "pointermove") {
        // 화면이 스스로 넘어가거나 아래 있던 것이 바뀌어도 브라우저는 마우스가 움직였다고 알린다. 자리가 정말 달라졌을 때만 센다.
        const { screenX: x, screenY: y } = e as PointerEvent;
        const was = place;
        place = { x, y };
        if (!was || (was.x === x && was.y === y)) return;
      }
      const now = Date.now();
      // 컴퓨터가 잠들었다 깬 직후처럼, 이미 잠겼어야 하는데 확인이 아직 안 돌았다. 깨우려고 누른 키가 앞사람 화면에 들어가지 않게 버린다.
      if (rest(now) <= 0) {
        if (e.cancelable) e.preventDefault();
        e.stopImmediatePropagation();
        return lock();
      }
      lastInput = now;
      untold = true;
      if (warning) {
        // 예고를 보고 손댄 것이다. 다른 탭과 서버에 바로 알리고 처음부터 다시 센다.
        share();
        tell();
        return check();
      }
      if (now - lastShare >= SHARE_MS) share();
      if (now >= nextPing) tell();
    };
    const onVisible = () => {
      // 뒤로 간 탭은 타이머가 느려지므로 가기 전에 알리고, 돌아오면 바로 확인한다.
      if (document.visibilityState === "visible") check();
      else if (untold) tell();
    };

    // 키와 누르기는 버릴 수 있어야 하므로 passive로 두지 않는다. 나머지는 스크롤을 늦추지 않게.
    const optionsOf = (ev: (typeof INPUT_EVENTS)[number]) => ({ capture: true, passive: ev !== "keydown" && ev !== "pointerdown" });
    for (const ev of INPUT_EVENTS) window.addEventListener(ev, onInput, optionsOf(ev));
    document.addEventListener("visibilitychange", onVisible);
    const stopListening = onPinActivity(check);
    checkEvery(CHECK_MS);
    check();
    return () => {
      for (const ev of INPUT_EVENTS) window.removeEventListener(ev, onInput, { capture: true });
      document.removeEventListener("visibilitychange", onVisible);
      stopListening();
      window.clearInterval(timer);
    };
  }, [sessionId, idleMs]);

  return (
    <>
      {/* 화면 읽기에는 시작할 때 한 번만. 1초마다 바뀌는 숫자는 읽지 않는다. 창이 떠 있어도 읽히게 자리를 늘 둔다. */}
      <p aria-live="polite" className="sr-only">
        {left !== null && `${spoken.current}초 뒤 잠겨요. 아무 키나 누르거나 마우스를 움직이면 계속 쓸 수 있어요.`}
      </p>
      {left !== null && <LockNote left={left} />}
    </>
  );
}

/** 알림이 비켜설 높이: 예고의 높이 44 + 사이 10. */
const NOTE_ROOM = 54;

/** 잠김 예고. 누를 수 없고 초점도 받지 않는다. 짧은 알림(Toaster)과 같은 자리의 맨 위에 뜨고, 알림은 그 아래로 비켜선다. */
function LockNote({ left }: { left: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const root = document.documentElement;
    root.style.setProperty("--lock-note", rem(NOTE_ROOM));
    return () => {
      root.style.removeProperty("--lock-note");
      const at = el.getBoundingClientRect();
      queueMicrotask(() => {
        if (!el.isConnected) leaveBehind(el, document.body, at, [{}, { opacity: 0 }], DUR.fast, undefined, 60);
      });
    };
  }, []);
  return (
    <div
      ref={ref}
      aria-hidden
      data-lock-note
      className="lock-note pointer-events-none fixed top-[calc(14px+var(--pan,0px))] left-[calc(50%+var(--toast-shift,0px))] z-60 flex h-11 items-center gap-2 rounded-toast bg-warnbg px-4 text-[15px] font-bold whitespace-nowrap text-warn2 shadow-toast"
    >
      <Icon name="lock" size={18} />
      <span>
        <span className="num">{left}</span>초 뒤 잠겨요
      </span>
    </div>
  );
}
