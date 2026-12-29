import { useId, useRef, useState, type FormEvent, type Ref } from "react";
import { giveTempPin, type AdminUser } from "../../api/admin";
import { ApiError } from "../../api/client";
import { Button } from "../../components/Button";
import { Field, inputClass } from "../../components/Field";
import { Modal } from "../../components/Modal";
import { toastError, toastSuccess } from "../../components/toast";
import { Hint } from "./ui";
import { useChangeEffect } from "../../lib/useChangeEffect";

/** 임시 PIN 무작위 6자리. 직원이 처음 쓸 때 바꾸므로 쉬운 숫자만 피한다. */
function randomPin(): string {
  for (;;) {
    const a = new Uint32Array(6);
    crypto.getRandomValues(a);
    const pin = [...a].map((n) => String(n % 10)).join("");
    const d = [...pin].map(Number);
    const steps = d.slice(1).map((x, i) => x - d[i]!);
    if (d.every((x) => x === d[0]) || steps.every((s) => s === 1) || steps.every((s) => s === -1)) continue;
    return pin;
  }
}

export const PIN_ERROR = "숫자 6자리를 넣거나 ‘무작위로’를 누르세요.";
export const isPin = (v: string) => /^\d{6}$/.test(v);

/** 임시 PIN 칸. 직원에게 불러 줘야 하므로 숫자를 가리지 않는다. */
export function TempPinField({ value, onChange, error, inputRef }: { value: string; onChange: (v: string) => void; error?: string; inputRef?: Ref<HTMLInputElement> }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <Field id={id} label="임시 PIN" error={error}>
        <div className="flex items-center gap-2">
          <input
            ref={inputRef}
            id={id}
            name="temp-pin"
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            maxLength={6}
            placeholder="숫자 6자리"
            value={value}
            onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
            aria-invalid={!!error || undefined}
            aria-describedby={error ? `${id}-error` : `${id}-hint`}
            className={inputClass(!!error, value ? "num tracking-[0.2em]" : "num")}
          />
          <Button
            icon="refresh"
            onClick={() => {
              onChange(randomPin());
              // 이어서 누른 Enter가 번호를 또 바꾸지 않고 칸에서 하던 대로 저장으로 가게.
              document.getElementById(id)?.focus();
            }}
          >
            무작위로
          </Button>
        </div>
      </Field>
      {!error && (
        <div id={`${id}-hint`}>
          <Hint>직원에게 직접 알려 주세요. 처음 쓸 때 자기 PIN으로 바꿔요.</Hint>
        </div>
      )}
    </div>
  );
}

/**
 * 방금 준 임시 PIN. 저장한 뒤에는 서버도 모르는 값이라 이 창에서 한 번만 보이고, 닫으면 사라진다(알림·저장소·기록에 남기지 않는다).
 * 저장하려고 누른 Enter가 이어져도 바로 닫히지 않게 초점은 닫기가 아니라 번호에 둔다.
 */
function ShownPin({ pin, ref }: { pin: string; ref?: Ref<HTMLParagraphElement> }) {
  return (
    <div className="flex flex-col gap-2">
      <p ref={ref} tabIndex={-1} aria-label={`임시 PIN ${[...pin].join(" ")}`} className="num rounded-ctl bg-mint2 py-4 text-center text-[36px] leading-none font-extrabold tracking-[0.2em] text-forest outline-none">
        {pin}
      </p>
      <Hint>처음 쓸 때 자기 PIN으로 바꿔요.</Hint>
    </div>
  );
}
const GIVEN_TEXT = "직원에게 직접 알려 주세요. \n이 창을 닫으면 다시 볼 수 없어요. 잊었으면 임시 PIN을 새로 주세요.";

export interface GivenPin {
  name: string;
  pin: string;
}

/** 직원을 추가한 뒤, 그 직원에게 줄 임시 PIN을 보인다. */
export function GivenPinDialog({ given, onClosed }: { given: GivenPin | null; onClosed: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLParagraphElement>(null);
  useChangeEffect(() => {
    if (given) setOpen(true);
  }, [given]);
  if (!given) return null;
  return (
    <Modal
      open={open}
      onOpenChange={setOpen}
      className="w-[min(92vw,32.5rem)]"
      title={`${given.name}의 임시 PIN`}
      description={<span className="keep-lines">{GIVEN_TEXT}</span>}
      initialFocus={() => ref.current}
      restoreFocus={onClosed}
      footer={
        <Button keys={["Esc"]} onClick={() => setOpen(false)}>
          닫기
        </Button>
      }
    >
      <ShownPin pin={given.pin} ref={ref} />
    </Modal>
  );
}

/** 임시 PIN 주기(처음 주기·잊었을 때·잠겼을 때, AD-09). 그 직원이 열어 둔 화면은 잠긴다. */
export function TempPinDialog({
  user,
  name,
  open,
  onOpenChange,
  onDone,
  restoreFocus,
}: {
  user: AdminUser;
  name: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onDone: () => Promise<unknown>;
  restoreFocus: () => void;
}) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  /** 저장했으면 같은 창이 그 번호를 보인다. */
  const [given, setGiven] = useState(false);
  const shownRef = useRef<HTMLParagraphElement>(null);
  const ref = useRef<HTMLInputElement>(null);
  const formId = useId();
  // 앞 직원에게 준 숫자가 다음 직원의 창에 남지 않게.
  useChangeEffect(() => {
    if (!open) return;
    setPin("");
    setError(undefined);
    setGiven(false);
  }, [open]);
  useChangeEffect(() => {
    if (given) shownRef.current?.focus();
  }, [given]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    if (!isPin(pin)) {
      setError(PIN_ERROR);
      ref.current?.focus();
      return;
    }
    setPending(true);
    try {
      await giveTempPin(user.id, pin);
    } catch (err) {
      if (err instanceof ApiError && err.code === "BAD_PIN") {
        setError(err.message);
        ref.current?.focus();
      } else toastError(err);
      await onDone();
      setPending(false);
      return;
    }
    toastSuccess(`${name}에게 임시 PIN을 줬어요.`);
    setGiven(true);
    setPending(false);
    await onDone();
  }

  return (
    <Modal
      open={open}
      onOpenChange={(o) => !pending && onOpenChange(o)}
      className="w-[min(92vw,32.5rem)]"
      title={given ? `${name}의 임시 PIN` : `${name}에게 임시 PIN 주기`}
      description={
        <span className="keep-lines">
          {given
            ? GIVEN_TEXT
              : user.pin.set
              ? "지금 PIN은 더 쓸 수 없게 되고, 열어 둔 화면도 잠겨요. \n잠긴 PIN도 이걸로 풀려요."
              : "이 직원을 고르고 들어올 수 있게 돼요."}
        </span>
      }
      initialFocus={() => ref.current}
      restoreFocus={() => {
        // 닫은 뒤에는 번호를 화면 쪽에도 들고 있지 않는다.
        setPin("");
        restoreFocus();
      }}
      footer={
        given ? (
          <Button keys={["Esc"]} onClick={() => onOpenChange(false)}>
            닫기
          </Button>
        ) : (
          <>
            <Button keys={["Esc"]} onClick={() => !pending && onOpenChange(false)}>
              취소
            </Button>
            <Button type="submit" form={formId} variant="primary" keys={["Enter"]} pending={pending}>
              임시 PIN 주기
            </Button>
          </>
        )
      }
    >
      {given ? (
        <ShownPin pin={pin} ref={shownRef} />
      ) : (
        <form id={formId} onSubmit={(e) => void submit(e)} noValidate>
          <TempPinField value={pin} onChange={(v) => (setPin(v), setError(undefined))} error={error} inputRef={ref} />
        </form>
      )}
    </Modal>
  );
}
