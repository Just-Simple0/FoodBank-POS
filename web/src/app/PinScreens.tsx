import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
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
  PC_KIND_LABEL,
  type ActiveMe,
  type Me,
  type PinStaff,
  type ThisPc,
} from "../api/me";
import { Button, Spinner } from "../components/Button";
import { Field, inputClass } from "../components/Field";
import { GiftBox, Icon } from "../components/Icon";
import { Tag } from "../components/Tag";
import { toastError, toastSuccess } from "../components/toast";
import { cn } from "../lib/cn";
import { shake } from "../lib/motion";
import { canPinLogin, clearPinUnsure, inPinTurn, markPinLocked, markPinUnsure, pinLockingSettled, pinUnsure, sharedPinActivity, sharePinActivity, trackPinLocking, usePinLocking } from "./pinLocal";
import { DigitBoxes } from "./DigitBoxes";
import { useScanGuard } from "./scanGuard";
import { DoorActions, DoorWait, StateLayout, whoOf } from "./StateScreen";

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

const SHARED_NOTE = "여러 직원이 함께 쓰는 PC예요.\n다 쓰면 ‘잠금’을 누르세요. 한동안 자리 비우면 다시 잠겨요.";

const MANAGERS_NOTE = "고른 책임자만 쓰는 PC예요.\n다 쓰면 ‘잠금’을 누르세요. 한동안 자리 비우면 다시 잠겨요.";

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
 * 누가 쓰는지 고르고(AC-08) PIN을 넣는다(AC-09). 책임자만 쓰는 PC에는 고른 책임자만 나오고, 한 사람뿐이면 바로 PIN부터다.
 * 고를 수 있는 사람은 책임자에게 PIN을 받은 사용 중 직원이다. 5번 틀리면 그 직원은 책임자가 풀 때까지 잠긴다.
 * blocked: 열린 세션이 있어도 이 브라우저에서는 열 수 없다(canPinLogin).
 * lastUserId: 이 창에서 앞서 쓰던 직원. 다른 직원이 들어오면 앞 직원이 보던 화면 대신 오늘 화면부터 연다.
 */
export function PinPickScreen({ pc, blocked, lastUserId = null }: { pc: ThisPc; blocked: boolean; lastUserId?: number | null }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const staff = usePinStaff();
  const [chosen, setChosen] = useState<PinStaff | null>(null);
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  /** 막 바코드가 찍혀 들어왔다. */
  const [scanned, setScanned] = useState(false);
  const locking = usePinLocking();
  const [allowed, setAllowed] = useState(canPinLogin);
  const pinRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  /** 고르기로 돌아오면 초점을 둘 직원. */
  const backTo = useRef<number | null>(null);

  const list = staff.data ?? [];
  const managers = pc.kind === "managers";
  /** 들어올 사람이 한 사람뿐인 PC. 받는 동안에도 고르기 화면이 스치지 않게 그렇게 본다. */
  const own = managers && list.length <= 1;
  const owner = own ? list[0] : undefined;
  // 고르고 있는 사이 이름이 바뀌면 따라가고, 삭제됐으면 고르기로 돌아간다(못 들어간 까닭을 보이는 중이면 그대로).
  const still = chosen && (list.find((s) => s.id === chosen.id) ?? (error ? chosen : null));
  const picked = own ? (owner && !owner.locked ? owner : null) : still;
  const pickedId = picked?.id ?? null;
  const showList = !picked && list.length > 0;
  // 목록을 새로 받아 넣을 사람이 바뀌었으면(한 사람만 쓰는 PC의 책임자가 바뀐 때) 앞사람의 칸에 적던 것을 이어 쓰지 않는다.
  const [formOf, setFormOf] = useState(pickedId);
  if (formOf !== pickedId) {
    setFormOf(pickedId);
    setPin("");
    setError(null);
    setScanned(false);
    setPending(false);
  }
  /** 지금 칸에서 보낸 것만 결과를 보이려고 센다. */
  const turn = useRef(0);
  // 사람이 바뀐 화면이 그려지는 바로 그때 센다. 그 틈에 앞사람의 것을 지금 것으로 보지 않게.
  useLayoutEffect(() => void turn.current++, [pickedId]);
  useEffect(() => {
    if (pickedId !== null) pinRef.current?.focus();
  }, [pickedId]);
  useEffect(() => {
    if (!showList) return;
    const cards = [...(listRef.current?.querySelectorAll<HTMLButtonElement>("button:enabled") ?? [])];
    (cards.find((c) => c.dataset.staff === String(backTo.current)) ?? cards[0])?.focus();
  }, [showList]);

  function choose(s: PinStaff | null) {
    if (!s) backTo.current = picked?.id ?? null;
    setChosen(s);
    setPin("");
    setError(null);
    setScanned(false);
  }
  useScanGuard(() => {
    if (!picked) return;
    setPin("");
    setError(null);
    setScanned(true);
  });

  /** 내 상태를 새로 받는다. 받지 못했으면 null. */
  const askMe = async (): Promise<Me | null> => {
    await qc.invalidateQueries({ queryKey: meKey, exact: true });
    const now = qc.getQueryState<Me>(meKey);
    return now?.status === "success" && !now.isInvalidated ? (now.data ?? null) : null;
  };
  /** 화면에 보이는 사람의 것인지 모르는 세션을 닫는다. 닫혔고 열린 세션이 없다는 답까지 받아야 문을 놓아준다. 못 받았으면 다음에 들어갈 때 바뀐다. */
  const close = async () => {
    let closed = false;
    await trackPinLocking(pinLock().then(() => (closed = true)));
    const now = await askMe();
    if (closed && now && now.state !== "ok") clearPinUnsure();
  };
  // 확인하지 못한 채 새로 고쳤거나 다른 탭에서 닫힌 때.
  const closeFirst = useRef(close);
  useEffect(() => {
    if (allowed && pinUnsure()) void inPinTurn(async () => void (pinUnsure() && (await closeFirst.current())));
  }, [allowed]);

  const canGoBack = !own && picked !== null && !pending;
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
    setScanned(false);
    if (!/^\d{6}$/.test(pin)) {
      setError("PIN은 숫자 6자리예요.");
      shake(pinRef.current?.parentElement);
      pinRef.current?.focus();
      return;
    }
    setPending(true);
    const mine = turn.current;
    const here = () => mine === turn.current;
    // 앞서 보낸 것이 끝난 뒤에 보낸다. 늦게 된 앞사람의 로그인이 다음 사람의 것을 덮지 않는다.
    await inPinTurn(async () => {
      /** 방금 연 세션. */
      let opened: number | null = null;
      /** 다음 차례로 넘기기 전에 끝나야 하는 뒷정리. */
      let tidy: Promise<void> | undefined;
      // 이 화면에서 열면 안 되는 세션이다. 서버에 닿지 못해도 다시 열리지 않게 먼저 가리고 닫는다.
      const drop = (id: number) => {
        markPinLocked(id);
        tidy = close();
      };
      /** 앞서 확인하지 못한 것이 아직 남아 있었는지. */
      let left = false;
      try {
        // 앞 직원의 잠금 요청이 아직 가는 중이면 끝난 뒤에 들어간다.
        await pinLockingSettled();
        if (!here()) return;
        left = pinUnsure();
        // 다른 탭에도 알릴 수 없으면 보내지 않는다.
        if (!markPinUnsure()) return setAllowed(false);
        opened = (await pinLogin(picked.id, pin)).sessionId;
        // 그사이 넣을 사람이 바뀌었다. 화면에 보이는 사람이 아니므로 방금 연 세션을 닫는다.
        if (!here()) return drop(opened);
        if (lastUserId !== null && lastUserId !== picked.id) await navigate("/", { replace: true });
        const now = await askMe();
        if (!here()) return drop(opened);
        if (now?.state === "ok" && now.pin.id === opened && now.user.id === picked.id) return clearPinUnsure();
        // PIN은 맞았지만 내 상태를 새로 받지 못했거나 그사이 다른 탭에서 바뀌었다. PIN은 그대로 두어 다시 누르기만 하면 된다.
        setError("들어가지 못했어요. 다시 눌러 주세요.");
        if (!now) drop(opened);
        else {
          // 다른 직원을 고른 뒤에 늦게 열리지 않게 이 세션은 더 쓰지 않는다.
          markPinLocked(opened);
          if (now.state !== "ok") clearPinUnsure();
        }
      } catch (err) {
        // 서버가 거절한 것이 아니면 세션이 열렸는지 모른다.
        if (opened !== null) drop(opened);
        else if (!(err instanceof ApiError && err.status >= 400 && err.status < 500)) tidy = close();
        else if (!left) clearPinUnsure();
        if (!here()) return;
        setPin("");
        if (err instanceof ApiError) {
          if (err.code === "WRONG_PIN") setError(remainingText(err, "PIN이"));
          else setError(err.message);
          if (err.code === "PIN_LOCKED" || err.code === "STAFF_NOT_FOUND") void qc.invalidateQueries({ queryKey: pinStaffKey });
        } else setError("들어가지 못했어요. 잠시 뒤 다시 해 보세요.");
        if (err instanceof ApiError && (err.code === "WRONG_PIN" || err.code === "PIN_LOCKED")) shake(pinRef.current?.parentElement);
        pinRef.current?.focus();
      } finally {
        if (here()) setPending(false);
        await tidy;
      }
    });
  }

  const layout = {
    tag: <Tag tone="green">{PC_KIND_LABEL[pc.kind]}</Tag>,
    who: whoOf(pc),
    sideNote: managers ? (own ? (owner ? `${owner.name}님만 쓰는 PC예요.` : undefined) : MANAGERS_NOTE) : SHARED_NOTE,
  };

  // 탭끼리 순서를 지킬 수 없으면 앞 직원의 화면이 보일 수 있어, 아예 들어가지 않는다.
  if (blocked || !allowed)
    return (
      <StateLayout
        {...layout}
        title="이 브라우저로는 들어갈 수 없어요"
        text={["크롬이나 엣지를 최신으로 업데이트한 뒤 다시 열어 주세요.\n업데이트했는데도 그러면 브라우저 설정에서 이 사이트의 데이터 저장을 허용해 주세요."]}
      />
    );

  if (picked)
    return (
      <StateLayout {...layout} title={`${picked.name}님, PIN을 넣으세요`}>
        <form onSubmit={submit} noValidate>
          <div className="mt-[30px] flex flex-col gap-2.5">
            <label htmlFor="pin-login" className="text-[14px] font-bold text-ink2">
              PIN
            </label>
            <DigitBoxes {...PIN_INPUT} masked ref={pinRef} id="pin-login" length={PIN_LENGTH} value={pin} onChange={setPin} invalid={!!error} aria-describedby={error ? "pin-login-error" : undefined} />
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
              {scanned && <p role="status">바코드는 들어온 뒤에 찍어 주세요.</p>}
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
            {!own && (
              <Button size="lg" keys={["Esc"]} disabled={pending} onClick={() => choose(null)}>
                다른 직원 고르기
              </Button>
            )}
          </DoorActions>
          <p className="mt-4 text-[14.5px] text-mut">PIN을 잊었거나 잠겼으면 책임자에게 임시 PIN을 달라고 하세요.</p>
          {pc.kind === "main" && picked.role === "manager" && (
            <p className="mt-1 text-[14.5px] text-mut">
              책임자가 혼자면 이 PC의 관리자 권한 PowerShell에서 <code translate="no">pos reset-pin</code>으로 임시 PIN을 만드세요.
            </p>
          )}
        </form>
      </StateLayout>
    );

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
          <p className="text-[18px] font-bold text-forest">{own ? "아직 PIN이 없어요" : "아직 PIN을 받은 직원이 없어요"}</p>
          <p className="mt-1.5 text-[16px] leading-[1.6] text-mut">책임자가 관리 → 직원에서 임시 PIN을 주세요.</p>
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
        <p className="mt-5 text-[14.5px] text-mut">{own ? "PIN을 여러 번 틀려 잠겼어요. 다른 책임자에게 풀어 달라고 하세요." : "잠긴 직원은 고를 수 없어요."}</p>
      </>
    );

  return (
    <StateLayout {...layout} wide title={!own ? "누가 쓰나요?" : staff.data ? "지금은 들어갈 수 없어요" : "PIN을 넣으세요"}>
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
export function PinChangeScreen({ me }: { me: ActiveMe }) {
  const lockNow = useLockNow();
  const [locking, setLocking] = useState(false);
  return (
    <StateLayout
      tag={<Tag tone="yellow">임시 PIN</Tag>}
      title={`${displayNameOf(me)}님, 내 PIN을 정하세요`}
      who={[{ label: "고른 직원", value: displayNameOf(me) }, ...whoOf(me.device)]}
      sideNote={me.device.kind === "managers" ? undefined : SHARED_NOTE}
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
            {me.device.kind === "managers" ? "잠금" : "잠금(다른 직원 고르기)"}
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
 * 고른 직원으로 쓰는 동안: 손대지 않은 시간이 idleMs를 넘으면 잠근다.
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
