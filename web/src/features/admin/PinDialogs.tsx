import { useEffect, useId, useRef, useState, type FormEvent, type Ref } from "react";
import { giveTempPin, type AdminUser } from "../../api/admin";
import { ApiError } from "../../api/client";
import { Button } from "../../components/Button";
import { Field, inputClass } from "../../components/Field";
import { Modal } from "../../components/Modal";
import { toastError, toastSuccess } from "../../components/toast";
import { Hint } from "./ui";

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

/** 임시 PIN 주기(처음 주기·잊었을 때·잠겼을 때, AD-09). 그 직원이 메인 PC에 열어 둔 화면은 잠긴다. */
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
  const ref = useRef<HTMLInputElement>(null);
  const formId = useId();
  // 앞 직원에게 준 숫자가 다음 직원의 창에 남지 않게.
  useEffect(() => {
    if (!open) return;
    setPin("");
    setError(undefined);
  }, [open]);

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
    toastSuccess(`${name}에게 임시 PIN을 줬어요. 직원에게 알려 주세요.`);
    await onDone();
    setPending(false);
    onOpenChange(false);
  }

  return (
    <Modal
      open={open}
      onOpenChange={(o) => !pending && onOpenChange(o)}
      className="w-[min(92vw,32.5rem)]"
      title={`${name}에게 임시 PIN 주기`}
      description={
        <span className="keep-lines">
          {user.pin.set
            ? "지금 PIN은 더 쓸 수 없게 되고, 메인 PC에 열어 둔 화면도 잠겨요. \n잠긴 PIN도 이걸로 풀려요."
            : "메인 PC에서 이 직원을 고를 수 있게 돼요."}
        </span>
      }
      initialFocus={() => ref.current}
      restoreFocus={restoreFocus}
      footer={
        <>
          <Button keys={["Esc"]} onClick={() => !pending && onOpenChange(false)}>
            취소
          </Button>
          <Button type="submit" form={formId} variant="primary" keys={["Enter"]} pending={pending}>
            임시 PIN 주기
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={(e) => void submit(e)} noValidate>
        <TempPinField value={pin} onChange={(v) => (setPin(v), setError(undefined))} error={error} inputRef={ref} />
      </form>
    </Modal>
  );
}
