import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode, type Ref } from "react";
import { useNavigate } from "react-router";
import { ApiError } from "../api/client";
import {
  changeMyPin,
  displayNameOf,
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
import { Button, Spinner } from "../components/Button";
import { Field, inputClass } from "../components/Field";
import { GiftBox, Icon } from "../components/Icon";
import { Kbd } from "../components/Kbd";
import { Tag } from "../components/Tag";
import { toastError, toastSuccess } from "../components/toast";
import { cn } from "../lib/cn";
import { shake } from "../lib/motion";
import { markPinLocked, pinLockingSettled, sharedPinActivity, sharePinActivity, trackPinLocking, usePinLocking } from "./pinLocal";
import { DEVICE_LABEL, deviceNameOf, DoorActions, DoorWait, StateLayout, whoOf, type WhoRow } from "./StateScreen";

const PIN_LENGTH = 6;
const digits = (v: string) => v.replace(/\D/g, "").slice(0, PIN_LENGTH);

/** PIN 입력칸의 공통 성질. 숫자 자판, 가려서 보이기, 비밀번호 관리자가 끼어들지 않게. */
const PIN_INPUT = { type: "password", inputMode: "numeric", autoComplete: "off", spellCheck: false, maxLength: PIN_LENGTH, pattern: "[0-9]{6}" } as const;

const remaining = (err: ApiError): number | null => {
  const left = Number(err.details?.remaining);
  return Number.isFinite(left) && left > 0 ? left : null;
};
const remainingText = (err: ApiError, what: string) => {
  const left = remaining(err);
  return left === null ? err.message : `${what} 맞지 않아요. ${left}번 더 틀리면 잠겨요.`;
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

const SHARED_NOTE = "여러 직원이 함께 쓰는 사무실 PC예요.\n다 쓰면 ‘잠금’을 누르세요. 한동안 자리 비우면 다시 잠겨요.";

/** 왼쪽 띠에 적을 것. 방금 잠가 서버가 아직 앞 직원으로 답하는 동안에는 그 이름을 적지 않는다. */
function sharedWho(me: Me): WhoRow[] {
  const device = deviceNameOf(me);
  return me.state === "pin_required" ? whoOf(me) : device ? [{ label: DEVICE_LABEL, value: device }] : [];
}

function Avatar({ name, off = false }: { name: string; off?: boolean }) {
  return (
    <span aria-hidden className={cn("flex size-11 shrink-0 items-center justify-center rounded-full text-[18px] font-extrabold", off ? "bg-chip text-dis" : "bg-mint text-forest")}>
      {[...name.trim()][0] ?? "?"}
    </span>
  );
}

function StaffTag({ staff: s }: { staff: PinStaff }) {
  return s.locked ? <Tag tone="red">잠김</Tag> : <Tag tone={s.role === "manager" ? "yellow" : "neutral"}>{ROLE_LABEL[s.role]}</Tag>;
}

/**
 * PIN 한 칸을 여섯 자리로 나눠 보여 준다. 진짜 입력은 위에 덮인 투명한 칸 하나라 붙여 넣기·지우기가 보통 칸처럼 되고,
 * 화면 읽기 프로그램에도 한 칸으로 읽힌다. 커서는 늘 끝에 둔다(보이는 자리와 어긋나지 않게).
 */
function PinBoxes({ id, value, onChange, invalid, describedBy, inputRef }: { id: string; value: string; onChange: (v: string) => void; invalid: boolean; describedBy?: string; inputRef: Ref<HTMLInputElement> }) {
  const at = Math.min(value.length, PIN_LENGTH - 1);
  return (
    <div className="group relative w-fit max-w-full">
      <div aria-hidden className="flex gap-3 max-[1099px]:gap-2">
        {Array.from({ length: PIN_LENGTH }, (_, i) => (
          <span
            key={i}
            className={cn(
              "flex h-19 w-16 items-center justify-center rounded-ctl-lg text-[22px] text-forest max-[1099px]:h-16 max-[1099px]:w-12",
              invalid ? "bg-redbg2 shadow-[inset_0_0_0_1.5px_var(--red)]" : "bg-fillh",
              i === at && "group-focus-within:bg-surface group-focus-within:shadow-[0_0_0_2.5px_var(--forest),0_0_0_6px_var(--glow)]",
            )}
          >
            {i < value.length && "●"}
          </span>
        ))}
      </div>
      <input
        {...PIN_INPUT}
        ref={inputRef}
        id={id}
        name={id}
        value={value}
        onChange={(e) => onChange(digits(e.target.value))}
        onSelect={(e) => {
          const el = e.currentTarget;
          if (el.selectionStart === el.selectionEnd && el.selectionEnd !== el.value.length) el.setSelectionRange(el.value.length, el.value.length);
        }}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        // 글자와 커서는 감추고 아래 여섯 자리로만 보인다. 투명한 테두리는 Windows 고대비에서 시스템 색으로 보인다.
        className="absolute inset-0 size-full cursor-text bg-transparent text-transparent caret-transparent outline-2 outline-offset-4 outline-transparent selection:bg-transparent"
      />
    </div>
  );
}

/**
 * 사무실 PC(공용 계정의 기기): 누가 쓰는지 고르고(AC-08) PIN을 넣는다(AC-09).
 * 고를 수 있는 사람은 책임자에게 PIN을 받은 사용 중 계정이다. 5번 틀리면 그 직원은 책임자가 풀 때까지 잠긴다.
 * lastUserId: 이 창에서 앞서 쓰던 직원. 다른 직원이 들어오면 앞 직원이 보던 화면 대신 오늘 화면부터 연다.
 */
export function PinPickScreen({ me, lastUserId = null }: { me: Me; lastUserId?: number | null }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const staff = usePinStaff(true);
  const [picked, setPicked] = useState<PinStaff | null>(null);
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const locking = usePinLocking();
  const pinRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  /** 고르기로 돌아오면 초점을 둘 직원. */
  const backTo = useRef<number | null>(null);

  const list = staff.data ?? [];
  const showList = !picked && list.length > 0;
  useEffect(() => {
    if (picked) pinRef.current?.focus();
  }, [picked]);
  useEffect(() => {
    if (!showList) return;
    const cards = [...(listRef.current?.querySelectorAll<HTMLButtonElement>("button:enabled") ?? [])];
    (cards.find((c) => c.dataset.staff === String(backTo.current)) ?? cards[0])?.focus();
  }, [showList]);

  function choose(s: PinStaff | null) {
    if (!s) backTo.current = picked?.id ?? null;
    setPicked(s);
    setPin("");
    setError(null);
  }

  const canGoBack = picked !== null && !pending;
  const back = useRef(() => {});
  useEffect(() => {
    back.current = () => choose(null);
  });
  useEffect(() => {
    if (!canGoBack) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.repeat || e.defaultPrevented) return;
      e.preventDefault();
      back.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canGoBack]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!picked || pending) return;
    if (!/^\d{6}$/.test(pin)) {
      setError("PIN은 숫자 6자리예요.");
      shake(pinRef.current?.parentElement);
      pinRef.current?.focus();
      return;
    }
    setPending(true);
    try {
      // 앞 직원의 잠금 요청이 아직 가는 중이면 끝난 뒤에 들어간다.
      await pinLockingSettled();
      await pinLogin(picked.id, pin);
      if (lastUserId !== null && lastUserId !== picked.id) await navigate("/", { replace: true });
      await qc.invalidateQueries({ queryKey: meKey, exact: true });
    } catch (err) {
      setPin("");
      if (err instanceof ApiError) {
        if (err.code === "WRONG_PIN") setError(remainingText(err, "PIN이"));
        else setError(err.message);
        if (err.code === "PIN_LOCKED" || err.code === "STAFF_NOT_FOUND") void qc.invalidateQueries({ queryKey: pinStaffKey });
        if (err.code === "NOT_SHARED") void qc.invalidateQueries({ queryKey: meKey, exact: true });
      } else setError("들어가지 못했어요. 잠시 뒤 다시 해 보세요.");
      if (err instanceof ApiError && (err.code === "WRONG_PIN" || err.code === "PIN_LOCKED")) shake(pinRef.current?.parentElement);
      pinRef.current?.focus();
    } finally {
      setPending(false);
    }
  }

  const layout = { tag: <Tag tone="green">사무실 PC</Tag>, who: sharedWho(me), sideNote: SHARED_NOTE };

  if (picked) {
    // 그사이 잠겼으면 새로 받은 목록의 상태로 보인다.
    const now = list.find((s) => s.id === picked.id) ?? picked;
    return (
      <StateLayout {...layout} title={`${picked.name}님, PIN을 넣으세요`}>
        <div className="mt-[22px] flex max-w-full items-center gap-3.5 self-start rounded-full bg-surface py-2.5 pr-5 pl-2.5 text-[18px] shadow-card">
          <Avatar name={now.name} />
          <b className="min-w-0 truncate font-bold">{now.name}</b>
          <StaffTag staff={now} />
        </div>
        <form onSubmit={submit} noValidate>
          <div className="mt-7 flex flex-col gap-2.5">
            <label htmlFor="pin-login" className="text-[14px] font-bold text-ink2">
              PIN
            </label>
            <PinBoxes id="pin-login" value={pin} onChange={setPin} invalid={!!error} describedBy={error ? "pin-login-error" : undefined} inputRef={pinRef} />
            {/* 오류가 떠도 아래 단추가 밀리지 않게 한 줄 자리를 늘 둔다. */}
            <div className="mt-0.5 flex min-h-6 flex-col gap-1.5 text-[15.5px]">
              <p id="pin-login-error" role="alert" className="flex items-center gap-[7px] font-semibold text-red empty:hidden">
                {error && (
                  <>
                    <Icon name="alert" size={16} />
                    {error}
                  </>
                )}
              </p>
              {locking && (
                <p role="status" className="flex items-center gap-[9px] text-mut">
                  <Spinner className="text-pine" />
                  <span>앞 화면을 잠그는 중이에요. 끝나면 들어가요.</span>
                </p>
              )}
            </div>
          </div>
          <DoorActions>
            <Button type="submit" variant="primary" size="lg" keys={["Enter"]} pending={pending}>
              들어가기
            </Button>
            {/* 들어가는 중에는 직원을 바꾸지 못하게 한다(늦게 온 결과가 다른 직원 이름 아래 열리지 않게). */}
            <Button size="lg" keys={["Esc"]} disabled={pending} onClick={() => choose(null)}>
              다른 직원 고르기
            </Button>
          </DoorActions>
          <p className="mt-4 text-[14.5px] text-mut">PIN을 잊었거나 잠겼으면 책임자에게 임시 PIN을 달라고 하세요.</p>
        </form>
      </StateLayout>
    );
  }

  let body: ReactNode;
  if (staff.isPending) body = <DoorWait className="mt-[34px] text-[17px]!">직원 목록을 불러오는 중…</DoorWait>;
  else if (staff.isError && !staff.data)
    body = (
      <>
        <p role="alert" className="keep-lines mt-[18px] text-[18px] leading-[1.65] text-ink2">
          {staff.error instanceof ApiError ? staff.error.message : "직원 목록을 불러오지 못했어요."}
        </p>
        <DoorActions>
          <Button autoFocus variant="primary" size="lg" keys={["Enter"]} onClick={() => void staff.refetch()} pending={staff.isFetching}>
            다시 불러오기
          </Button>
        </DoorActions>
      </>
    );
  else if (list.length === 0)
    body = (
      <div className="mt-[30px] flex max-w-[720px] items-start gap-[18px] rounded-panel bg-surface px-[26px] py-6 shadow-card">
        <GiftBox size={40} outline />
        <div>
          <p className="text-[18px] font-bold text-forest">아직 PIN을 받은 직원이 없어요</p>
          <p className="mt-1.5 text-[16px] leading-[1.6] text-mut">책임자가 자기 계정으로 들어온 기기에서 관리 → 사용자 관리로 가서, 책임자 자신과 직원에게 임시 PIN을 주세요.</p>
        </div>
      </div>
    );
  else
    body = (
      <>
        <ul ref={listRef} aria-label="직원 목록" className="mt-[30px] grid grid-cols-[repeat(auto-fill,minmax(min(100%,250px),1fr))] gap-3.5">
          {list.map((s) => (
            <li key={s.id} className="min-w-0">
              <button
                type="button"
                data-staff={s.id}
                disabled={s.locked}
                onClick={() => choose(s)}
                className={cn(
                  "flex h-22 w-full items-center gap-3.5 rounded-panel px-[22px] text-left text-[20px]",
                  s.locked
                    ? "bg-surface3 text-dis shadow-[inset_0_0_0_1px_var(--line2)]"
                    : "bg-surface text-ink shadow-card transition-[background-color,transform] duration-150 ease-out-quick hover:bg-mint2 motion-safe:active:not-focus-visible:scale-[0.98]",
                )}
              >
                <Avatar name={s.name} off={s.locked} />
                <b className="min-w-0 flex-1 truncate font-bold">{s.name}</b>
                <StaffTag staff={s} />
              </button>
            </li>
          ))}
        </ul>
        <p className="mt-5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[14.5px] text-mut">
          <span className="inline-flex items-center gap-1 touch:hidden">
            <Kbd keys={["Tab"]} />
            으로 옮기고
          </span>
          <span className="inline-flex items-center gap-1 touch:hidden">
            <Kbd keys={["Enter"]} />로 골라요.
          </span>
          잠긴 직원은 고를 수 없어요.
        </p>
      </>
    );

  return (
    <StateLayout {...layout} wide title="누가 쓰나요?">
      {body}
    </StateLayout>
  );
}

type PinFields = "current" | "next" | "again";

/**
 * 내 PIN 바꾸기. 임시 PIN을 받고 처음 들어왔을 때(forced, AC-10)와 내 정보(ME-05)에서 함께 쓴다. 칸과 문구는 같고 놓는 자리만 다르다.
 * 지금 PIN을 틀리면 고를 때와 같이 횟수를 센다(5번이면 잠김).
 * extra: 단추 옆에 더 둘 단추(AC-10의 잠금).
 */
export function PinChangeForm({ forced = false, extra }: { forced?: boolean; extra?: ReactNode }) {
  const qc = useQueryClient();
  const [values, setValues] = useState({ current: "", next: "", again: "" });
  const [errors, setErrors] = useState<Partial<Record<PinFields, string>>>({});
  const [pending, setPending] = useState(false);
  const ids = { current: useId(), next: useId(), again: useId() };
  const refs = { current: useRef<HTMLInputElement>(null), next: useRef<HTMLInputElement>(null), again: useRef<HTMLInputElement>(null) };

  useEffect(() => {
    if (forced) refs.current.current?.focus();
    // 들어왔을 때 한 번만.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function fail(e: typeof errors) {
    setErrors(e);
    const first = (["current", "next", "again"] as const).find((k) => e[k]);
    if (first) refs[first].current?.focus();
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    const { current, next, again } = values;
    const found: typeof errors = {};
    if (!/^\d{6}$/.test(current)) found.current = forced ? "책임자에게 받은 임시 PIN을 넣으세요." : "지금 PIN을 넣으세요.";
    const weak = weakPinReason(next);
    if (weak) found.next = weak;
    else if (next === current) found.next = "지금 PIN과 다른 숫자로 정하세요.";
    if (!found.next && again !== next) found.again = "새 PIN이 서로 달라요. 다시 넣어 주세요.";
    if (Object.keys(found).length) return fail(found);

    setPending(true);
    try {
      await changeMyPin(current, next);
      setValues({ current: "", next: "", again: "" });
      setErrors({});
      toastSuccess("PIN을 바꿨어요.");
      await qc.invalidateQueries({ queryKey: meKey, exact: true });
    } catch (err) {
      const code = err instanceof ApiError ? err.code : null;
      if (err instanceof ApiError && code === "WRONG_PIN") {
        setValues((v) => ({ ...v, current: "" }));
        fail({ current: remainingText(err, forced ? "지금 PIN이" : "PIN이") });
      } else if (err instanceof ApiError && (code === "WEAK_PIN" || code === "SAME_PIN")) {
        fail({ next: err.message });
      } else if (err instanceof ApiError && err.status > 0 && err.status < 500) {
        setErrors({});
        toastError(err);
        if (code === "PIN_LOCKED") {
          setValues({ current: "", next: "", again: "" });
          await qc.invalidateQueries({ queryKey: meKey, exact: true });
        }
      } else toastError(null, "PIN을 바꾸지 못했어요. 잠시 뒤 다시 눌러 주세요.");
    } finally {
      setPending(false);
    }
  }

  const field = (k: PinFields, label: string) => (
    <Field id={ids[k]} label={label} error={errors[k]}>
      <input
        {...PIN_INPUT}
        ref={refs[k]}
        id={ids[k]}
        name={`pin-${k}`}
        placeholder="숫자 6자리"
        value={values[k]}
        onChange={(e) => setValues((v) => ({ ...v, [k]: digits(e.target.value) }))}
        aria-invalid={!!errors[k] || undefined}
        aria-describedby={errors[k] ? `${ids[k]}-error` : `${ids.next}-rule`}
        className={inputClass(!!errors[k], cn("num", values[k] && "tracking-[0.2em]"))}
      />
    </Field>
  );
  const rule = (
    <p id={`${ids.next}-rule`} className="text-[12.5px] text-mut">
      같은 숫자, 123456처럼 이어지는 숫자는 쓸 수 없어요.
    </p>
  );

  if (forced)
    return (
      <form onSubmit={submit} noValidate>
        <div className="mt-[26px] flex max-w-[420px] flex-col gap-3.5">
          {field("current", "받은 임시 PIN")}
          {field("next", "새 PIN")}
          {field("again", "새 PIN 한 번 더")}
          {rule}
        </div>
        <DoorActions>
          <Button type="submit" variant="primary" size="lg" keys={["Enter"]} pending={pending}>
            PIN 바꾸기
          </Button>
          {extra}
        </DoorActions>
      </form>
    );

  // 다 적기 전에는 보조 단추 모양으로 두어, 이 화면의 주 단추처럼 보이지 않게 한다.
  const ready = Object.values(values).every((v) => v.length === PIN_LENGTH);
  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-3">
      {field("current", "지금 PIN")}
      <div className="grid grid-cols-2 items-start gap-3">
        {field("next", "새 PIN")}
        {field("again", "새 PIN 한 번 더")}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-52">{rule}</div>
        <Button type="submit" variant={ready ? "primary" : "secondary"} keys={["Enter"]} pending={pending}>
          PIN 바꾸기
        </Button>
        {extra}
      </div>
    </form>
  );
}

/** 임시 PIN으로 들어왔을 때(AC-10): 자기 PIN으로 바꾸기 전에는 다른 화면을 열지 않는다. */
export function PinChangeScreen({ me }: { me: Me }) {
  const lockNow = useLockNow();
  const [locking, setLocking] = useState(false);
  const name = me.user.displayName?.trim() || "직원";
  const device = deviceNameOf(me);
  return (
    <StateLayout
      tag={<Tag tone="yellow">임시 PIN</Tag>}
      title={`${name}님, 내 PIN을 정하세요`}
      who={[
        { label: "고른 직원", value: displayNameOf(me), sub: me.user.mainPcOnly ? "사무실 PC 전용" : me.user.login },
        ...(device ? [{ label: DEVICE_LABEL, value: device }] : []),
      ]}
      sideNote={SHARED_NOTE}
      text={["책임자가 준 임시 PIN으로 들어왔어요. 나만 아는 숫자 6자리로 바꿔야 쓸 수 있어요."]}
    >
      <PinChangeForm
        forced
        extra={
          <Button
            size="lg"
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
      />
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
