import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ApiError } from "../api/client";
import {
  changeMyPin,
  meKey,
  pinActivity,
  pinLock,
  pinLogin,
  pinStaffKey,
  ROLE_LABEL,
  usePinStaff,
  weakPinReason,
  type Me,
  type PinStaff,
} from "../api/me";
import { Button } from "../components/Button";
import { Tag } from "../components/Tag";
import { toastError, toastSuccess } from "../components/toast";
import { cn } from "../lib/cn";
import { inputClass } from "../features/provision/Field";
import { markPinLocked, pinLockingSettled, sharedPinActivity, sharePinActivity, trackPinLocking, usePinLocking } from "./pinLocal";
import { StateLayout } from "./StateScreen";

/** PIN 입력칸 공통. 숫자 자판, 가려서 보이기, 비밀번호 관리자가 끼어들지 않게. */
function PinInput({
  id,
  value,
  onChange,
  invalid,
  describedBy,
  inputRef,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  invalid: boolean;
  describedBy?: string;
  inputRef?: React.Ref<HTMLInputElement>;
}) {
  return (
    <input
      ref={inputRef}
      id={id}
      name={id}
      type="password"
      inputMode="numeric"
      autoComplete="off"
      spellCheck={false}
      maxLength={6}
      pattern="[0-9]{6}"
      placeholder="숫자 6자리…"
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      className={inputClass(invalid, "num tracking-[0.3em]")}
    />
  );
}

const remainingText = (err: ApiError) => {
  const left = Number(err.details?.remaining);
  return Number.isFinite(left) && left > 0 ? `PIN이 맞지 않아요. ${left}번 더 틀리면 잠겨요.` : err.message;
};

/**
 * 화면을 잠그고(세션 끝) 직원 고르기로 돌아간다.
 * 서버에 묻기 전에 먼저 이 세션을 가린다. 서버에 닿지 못하거나 오류가 나도 가린 채로 두어,
 * 공용 PC에서 앞 직원의 화면이 다시 보이지 않게 한다(새로 들어가면 세션이 바뀌어 풀린다).
 */
export function useLockNow() {
  const qc = useQueryClient();
  return async () => {
    const sessionId = qc.getQueryData<Me>(meKey)?.pin?.id;
    if (sessionId !== undefined) markPinLocked(sessionId);
    // 실패해도(이미 끝난 세션이거나 연결이 끊김) 화면은 위에서 이미 가렸다. 다음 확인에서 서버가 막는다.
    // 요청이 끝날 때까지 이 탭에서는 다음 로그인을 보내지 않는다(잠금과 로그인의 순서를 지키려고).
    await trackPinLocking(pinLock());
    await qc.invalidateQueries({ queryKey: meKey, exact: true });
  };
}

/**
 * 메인 PC(공용 계정의 기기): 누가 쓰는지 고르고 PIN을 넣는다.
 * 고를 수 있는 사람은 관리직에게 PIN을 받은 사용 중 계정이다. 5번 틀리면 그 직원은 관리직이 풀 때까지 잠긴다.
 */
export function PinPickScreen({ me }: { me: Me }) {
  const qc = useQueryClient();
  const staff = usePinStaff(true);
  const [picked, setPicked] = useState<PinStaff | null>(null);
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const locking = usePinLocking();
  const pinRef = useRef<HTMLInputElement>(null);
  const errorId = useId();

  useEffect(() => {
    if (picked) pinRef.current?.focus();
  }, [picked]);

  function choose(s: PinStaff | null) {
    setPicked(s);
    setPin("");
    setError(null);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!picked) return;
    if (!/^\d{6}$/.test(pin)) {
      setError("PIN은 숫자 6자리예요.");
      pinRef.current?.focus();
      return;
    }
    setPending(true);
    try {
      // 앞 직원의 잠금 요청이 아직 가는 중이면 끝난 뒤에 들어간다.
      await pinLockingSettled();
      await pinLogin(picked.id, pin);
      await qc.invalidateQueries({ queryKey: meKey, exact: true });
    } catch (err) {
      setPin("");
      if (err instanceof ApiError) {
        if (err.code === "WRONG_PIN") setError(remainingText(err));
        else setError(err.message);
        if (err.code === "PIN_LOCKED" || err.code === "STAFF_NOT_FOUND") void qc.invalidateQueries({ queryKey: pinStaffKey });
        if (err.code === "NOT_SHARED") void qc.invalidateQueries({ queryKey: meKey, exact: true });
      } else setError("들어가지 못했어요. 잠시 뒤 다시 해 보세요.");
      pinRef.current?.focus();
    } finally {
      setPending(false);
    }
  }

  const list = staff.data ?? [];
  return (
    <StateLayout
      tag={<Tag tone="leaf">메인 PC</Tag>}
      title={picked ? `${picked.name}님, PIN을 넣으세요` : "누가 쓰나요?"}
      footer={
        <>
          이 기기는 여러 직원이 함께 쓰는 공용 기기예요. 다 쓰면 <span className="font-semibold text-ink">잠금</span>을 누르세요. 한동안 손대지 않아도
          저절로 잠겨요.
          {me.device && (
            <span translate="no" className="mt-1 block break-all text-ink-faint">
              {me.device.name}
            </span>
          )}
        </>
      }
    >
      {picked ? (
        <form onSubmit={submit} noValidate className="space-y-3">
          <label htmlFor="pin-login" className="block text-sm font-semibold text-ink">
            PIN
          </label>
          <PinInput id="pin-login" value={pin} onChange={setPin} invalid={!!error} describedBy={error ? errorId : undefined} inputRef={pinRef} />
          <p id={errorId} role="alert" aria-live="polite" className={cn("min-h-5 text-sm font-medium text-danger", !error && "sr-only")}>
            {error ?? ""}
          </p>
          {locking && (
            <p role="status" className="text-sm text-ink-soft">
              앞 화면을 잠그는 중이에요. 끝나면 들어가요.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" pending={pending}>
              들어가기
            </Button>
            {/* 들어가는 중에는 직원을 바꾸지 못하게 한다(늦게 온 결과가 다른 직원 이름 아래 열리지 않게). */}
            <Button variant="ghost" disabled={pending} onClick={() => choose(null)}>
              다른 직원 고르기
            </Button>
          </div>
          <p className="text-sm">PIN을 잊었거나 잠겼으면 관리직에게 임시 PIN을 달라고 하세요.</p>
        </form>
      ) : staff.isPending ? (
        <p role="status">직원 목록을 불러오는 중…</p>
      ) : staff.isError ? (
        <>
          <p role="alert">{staff.error instanceof ApiError ? staff.error.message : "직원 목록을 불러오지 못했어요."}</p>
          <Button className="mt-2" onClick={() => void staff.refetch()} pending={staff.isFetching}>
            다시 불러오기
          </Button>
        </>
      ) : list.length === 0 ? (
        <p>아직 PIN을 받은 직원이 없어요. 관리직이 자기 기기에서 관리 → 사용자 관리로 가서 직원에게 임시 PIN을 주세요.</p>
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2" aria-label="직원 목록">
          {list.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                disabled={s.locked}
                onClick={() => choose(s)}
                className={cn(
                  "flex w-full items-center justify-between gap-3 rounded-ctl border border-line bg-paper px-4 py-3 text-left",
                  "transition-[background-color,border-color,transform] duration-150 ease-out active:scale-[0.98]",
                  "hover:border-leaf hover:bg-leaf-soft/40 focus-visible:outline-2 focus-visible:outline-leaf",
                  "disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:border-line disabled:hover:bg-paper disabled:active:scale-100",
                )}
              >
                <span className="min-w-0 truncate text-[16px] font-semibold text-ink">{s.name}</span>
                {s.locked ? <Tag tone="danger">잠김</Tag> : <Tag tone={s.role === "manager" ? "grain" : "neutral"}>{ROLE_LABEL[s.role]}</Tag>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </StateLayout>
  );
}

/**
 * 내 PIN 바꾸기. 임시 PIN을 받고 처음 들어왔을 때(forced)와 내 정보에서 함께 쓴다.
 * 지금 PIN을 틀리면 고를 때와 같이 횟수를 센다(5번이면 잠김).
 */
export function PinChangeForm({ forced = false }: { forced?: boolean }) {
  const qc = useQueryClient();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [errors, setErrors] = useState<{ current?: string; next?: string; again?: string }>({});
  const [pending, setPending] = useState(false);
  const ids = { current: useId(), next: useId(), again: useId() };
  const refs = { current: useRef<HTMLInputElement>(null), next: useRef<HTMLInputElement>(null), again: useRef<HTMLInputElement>(null) };

  function fail(e: typeof errors) {
    setErrors(e);
    const first = (["current", "next", "again"] as const).find((k) => e[k]);
    if (first) refs[first].current?.focus();
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const found: typeof errors = {};
    if (!/^\d{6}$/.test(current)) found.current = forced ? "관리직에게 받은 임시 PIN을 넣으세요." : "지금 PIN을 넣으세요.";
    const weak = weakPinReason(next);
    if (weak) found.next = weak;
    else if (next === current) found.next = "지금 PIN과 다른 숫자로 정하세요.";
    if (!found.next && again !== next) found.again = "새 PIN이 서로 달라요. 다시 넣어 주세요.";
    if (Object.keys(found).length) return fail(found);

    setPending(true);
    try {
      await changeMyPin(current, next);
      setCurrent("");
      setNext("");
      setAgain("");
      setErrors({});
      toastSuccess("PIN을 바꿨어요.");
      await qc.invalidateQueries({ queryKey: meKey, exact: true });
    } catch (err) {
      if (err instanceof ApiError && err.code === "WRONG_PIN") {
        setCurrent("");
        fail({ current: remainingText(err) });
      } else if (err instanceof ApiError && (err.code === "WEAK_PIN" || err.code === "SAME_PIN")) {
        fail({ next: err.message });
      } else if (err instanceof ApiError && err.code === "PIN_LOCKED") {
        toastError(err);
        await qc.invalidateQueries({ queryKey: meKey, exact: true });
      } else toastError(err);
    } finally {
      setPending(false);
    }
  }

  const field = (k: "current" | "next" | "again", label: string, value: string, set: (v: string) => void) => (
    <div>
      <label htmlFor={ids[k]} className="mb-1.5 block text-sm font-semibold text-ink">
        {label}
      </label>
      <PinInput
        id={ids[k]}
        value={value}
        onChange={set}
        invalid={!!errors[k]}
        describedBy={errors[k] ? `${ids[k]}-error` : undefined}
        inputRef={refs[k]}
      />
      {errors[k] && (
        <p id={`${ids[k]}-error`} className="mt-1.5 text-sm font-medium text-danger">
          {errors[k]}
        </p>
      )}
    </div>
  );

  return (
    <form onSubmit={submit} noValidate className="max-w-xs space-y-3">
      {field("current", forced ? "받은 임시 PIN" : "지금 PIN", current, setCurrent)}
      {field("next", "새 PIN", next, setNext)}
      {field("again", "새 PIN 한 번 더", again, setAgain)}
      <p className="text-sm text-ink-soft">같은 숫자만 쓰거나 123456처럼 이어지는 숫자는 쓸 수 없어요.</p>
      <Button type="submit" variant="primary" pending={pending}>
        PIN 바꾸기
      </Button>
    </form>
  );
}

/** 임시 PIN으로 들어왔을 때: 자기 PIN으로 바꾸기 전에는 다른 화면을 열지 않는다. */
export function PinChangeScreen({ me }: { me: Me }) {
  const lockNow = useLockNow();
  const [locking, setLocking] = useState(false);
  return (
    <StateLayout
      tag={<Tag tone="grain">임시 PIN</Tag>}
      title={`${me.user.displayName?.trim() || "직원"}님, 내 PIN을 정하세요`}
      footer={
        <Button
          variant="ghost"
          pending={locking}
          onClick={async () => {
            setLocking(true);
            try {
              await lockNow();
            } finally {
              setLocking(false);
            }
          }}
        >
          잠금(다른 직원 고르기)
        </Button>
      }
    >
      <p>관리직이 준 임시 PIN으로 들어왔어요. 나만 아는 숫자 6자리로 바꿔야 쓸 수 있어요.</p>
      <PinChangeForm forced />
    </StateLayout>
  );
}

/** 손을 댄 것으로 보는 입력. 마우스를 움직여도 쓰는 중으로 본다. */
const INPUT_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;
/** 서버에 '쓰는 중'을 알리는 최소 간격. 서버는 읽기 요청으로는 잠금 시간을 늘리지 않는다. */
const PING_MS = 30_000;
const CHECK_MS = 5_000;

/** 다른 탭에 '손댔음'을 적는 최소 간격. 잠금 확인 간격보다 짧게. */
const SHARE_MS = 1_000;

/**
 * 공용 기기에서 고른 직원으로 쓰는 동안: 손대지 않은 시간이 idleMs를 넘으면 잠근다.
 * 손댄 시각은 같은 세션을 쓰는 탭끼리 나누므로, 한 탭에서 쓰는 동안 다른 탭이 혼자 잠그지 않는다.
 * 서버도 같은 시간으로 세션을 끝내므로, 이 화면이 멈춰 있어도 다음 요청은 막힌다.
 */
export function PinIdleLock({ sessionId, idleMs }: { sessionId: number; idleMs: number }) {
  const lockNow = useLockNow();
  const lockRef = useRef(lockNow);
  lockRef.current = lockNow;

  useEffect(() => {
    // 새로 고쳤거나 다시 그려져도 마지막 입력부터 센다. 이 세션의 기록이 아직 없으면 지금부터 세고 적어 둔다.
    const shared = sharedPinActivity(sessionId);
    let lastInput = shared || Date.now();
    if (!shared) sharePinActivity(sessionId, lastInput);
    let lastPing = Date.now();
    let lastShare = 0;
    let locked = false;
    const onInput = () => {
      const now = Date.now();
      lastInput = now;
      if (now - lastShare >= SHARE_MS) {
        lastShare = now;
        sharePinActivity(sessionId, now);
      }
      if (now - lastPing >= PING_MS) {
        lastPing = now;
        pinActivity().catch(() => undefined);
      }
    };
    const check = () => {
      lastInput = Math.max(lastInput, sharedPinActivity(sessionId));
      if (locked || Date.now() - lastInput < idleMs) return;
      locked = true;
      void lockRef.current();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") check();
    };
    for (const ev of INPUT_EVENTS) window.addEventListener(ev, onInput, { capture: true, passive: true });
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(check, CHECK_MS);
    return () => {
      for (const ev of INPUT_EVENTS) window.removeEventListener(ev, onInput, { capture: true });
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
    };
  }, [sessionId, idleMs]);

  return null;
}
