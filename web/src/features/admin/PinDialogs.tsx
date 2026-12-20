import { useId, useRef, useState, type FormEvent } from "react";
import { addMainPcUser, giveTempPin, type AdminUser } from "../../api/admin";
import { ApiError } from "../../api/client";
import { ROLE_LABEL, type Role } from "../../api/me";
import { Button } from "../../components/Button";
import { Modal } from "../../components/Modal";
import { toastError, toastSuccess } from "../../components/toast";
import { inputClass, smallSelectClass } from "../../components/Field";
import { josa } from "../../lib/josa";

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

function TempPinField({ id, value, onChange, error, inputRef }: { id: string; value: string; onChange: (v: string) => void; error?: string; inputRef?: React.Ref<HTMLInputElement> }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-semibold">
        임시 PIN
      </label>
      <div className="flex gap-2">
        <input
          ref={inputRef}
          id={id}
          name="temp-pin"
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          maxLength={6}
          placeholder="숫자 6자리…"
          value={value}
          onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
          aria-invalid={!!error || undefined}
          aria-describedby={error ? `${id}-error` : `${id}-hint`}
          className={inputClass(!!error, "num tracking-[0.2em]")}
        />
        <Button onClick={() => onChange(randomPin())}>무작위로</Button>
      </div>
      {error ? (
        <p id={`${id}-error`} className="mt-1.5 text-sm font-medium text-red">
          {error}
        </p>
      ) : (
        <p id={`${id}-hint`} className="mt-1.5 text-sm text-mut">
          직원에게 직접 알려 주세요. 처음 쓸 때 자기 PIN으로 바꿔요.
        </p>
      )}
    </div>
  );
}

/** 임시 PIN 주기(처음 주기·잊었을 때·잠겼을 때). 그 직원이 메인 PC에 열어 둔 화면은 잠긴다. */
export function TempPinDialog({
  user,
  name,
  open,
  onOpenChange,
  onDone,
}: {
  user: AdminUser;
  name: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onDone: () => Promise<unknown>;
}) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const id = useId();
  const ref = useRef<HTMLInputElement>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!/^\d{6}$/.test(pin)) {
      setError("숫자 6자리를 넣거나 '무작위로'를 누르세요.");
      ref.current?.focus();
      return;
    }
    setPending(true);
    try {
      await giveTempPin(user.id, pin);
      toastSuccess(`${name}에게 임시 PIN을 줬어요. 직원에게 알려 주세요.`);
      onOpenChange(false);
    } catch (err) {
      if (err instanceof ApiError && err.code === "BAD_PIN") {
        setError(err.message);
        ref.current?.focus();
      } else toastError(err);
    } finally {
      await onDone();
      setPending(false);
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          setPin("");
          setError(undefined);
        }
        onOpenChange(o);
      }}
      title={`${name}에게 임시 PIN 주기`}
      description={
        user.pin.set
          ? "지금 PIN은 더 쓸 수 없게 되고, 메인 PC에 열어 둔 화면도 잠겨요. 잠긴 PIN도 이걸로 풀려요."
          : "메인 PC에서 이 직원을 고를 수 있게 돼요."
      }
      initialFocus={() => ref.current}
    >
      <form onSubmit={submit} noValidate className="space-y-5">
        <TempPinField id={id} value={pin} onChange={(v) => (setPin(v), setError(undefined))} error={error} inputRef={ref} />
        <div className="flex justify-end gap-2">
          <Button onClick={() => onOpenChange(false)}>취소</Button>
          <Button type="submit" variant="primary" pending={pending}>
            임시 PIN 주기
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Tailscale 계정이 없는 직원을 이름과 임시 PIN으로 추가. 메인 PC에서 고를 때만 쓸 수 있다. */
export function AddMainPcUserDialog({ open, onOpenChange, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; onDone: () => Promise<unknown> }) {
  const [name, setName] = useState("");
  const [role, setRole] = useState<Role>("staff");
  const [pin, setPin] = useState("");
  const [errors, setErrors] = useState<{ name?: string; pin?: string }>({});
  const [pending, setPending] = useState(false);
  const nameId = useId();
  const roleId = useId();
  const pinId = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const pinRef = useRef<HTMLInputElement>(null);

  function reset() {
    setName("");
    setRole("staff");
    setPin("");
    setErrors({});
  }

  function fail(e: typeof errors) {
    setErrors(e);
    (e.name ? nameRef : pinRef).current?.focus();
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const found: typeof errors = {};
    const trimmed = name.trim();
    if (!trimmed) found.name = "이름을 적으세요.";
    else if (trimmed.length > 40) found.name = "이름은 40자까지예요.";
    if (!/^\d{6}$/.test(pin)) found.pin = "숫자 6자리를 넣거나 '무작위로'를 누르세요.";
    if (found.name || found.pin) return fail(found);
    setPending(true);
    try {
      await addMainPcUser({ name: trimmed, role, pin });
      toastSuccess(`${josa(trimmed, "을/를")} ${josa(ROLE_LABEL[role], "(으)로")} 추가했어요. 임시 PIN을 직원에게 알려 주세요.`);
      reset();
      onOpenChange(false);
    } catch (err) {
      if (err instanceof ApiError && err.code === "NAME_TAKEN") fail({ name: err.message });
      else if (err instanceof ApiError && err.code === "BAD_PIN") fail({ pin: err.message });
      else toastError(err);
    } finally {
      await onDone();
      setPending(false);
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        if (!o) reset();
        onOpenChange(o);
      }}
      title="메인 PC 전용 직원 추가"
      description="Tailscale 계정이 없는 직원도 메인 PC에서 이름을 고르고 PIN을 넣어 일할 수 있어요. 기록에는 이 이름이 남아요."
      initialFocus={() => nameRef.current}
    >
      <form onSubmit={submit} noValidate className="space-y-4">
        <div>
          <label htmlFor={nameId} className="mb-1.5 block text-sm font-semibold">
            이름
          </label>
          <input
            ref={nameRef}
            id={nameId}
            name="staff-name"
            autoComplete="off"
            maxLength={40}
            placeholder="예: 박지원…"
            value={name}
            onChange={(e) => (setName(e.target.value), setErrors((x) => ({ ...x, name: undefined })))}
            aria-invalid={!!errors.name || undefined}
            aria-describedby={errors.name ? `${nameId}-error` : undefined}
            className={inputClass(!!errors.name)}
          />
          {errors.name && (
            <p id={`${nameId}-error`} className="mt-1.5 text-sm font-medium text-red">
              {errors.name}
            </p>
          )}
        </div>
        <div>
          <label htmlFor={roleId} className="mb-1.5 block text-sm font-semibold">
            역할
          </label>
          <select id={roleId} className={smallSelectClass} value={role} onChange={(e) => setRole(e.target.value as Role)}>
            <option value="staff">{ROLE_LABEL.staff}</option>
            <option value="manager">{ROLE_LABEL.manager}</option>
          </select>
        </div>
        <TempPinField id={pinId} value={pin} onChange={(v) => (setPin(v), setErrors((x) => ({ ...x, pin: undefined })))} error={errors.pin} inputRef={pinRef} />
        <div className="flex justify-end gap-2 pt-1">
          <Button onClick={() => onOpenChange(false)}>취소</Button>
          <Button type="submit" variant="primary" pending={pending}>
            추가
          </Button>
        </div>
      </form>
    </Modal>
  );
}
