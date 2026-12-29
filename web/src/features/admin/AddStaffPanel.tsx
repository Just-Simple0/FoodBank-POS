import { useEffect, useRef, useState } from "react";
import { useBlocker } from "react-router";
import { addMainPcUser } from "../../api/admin";
import { ApiError } from "../../api/client";
import { ROLE_LABEL, type Role } from "../../api/me";
import { Button } from "../../components/Button";
import { Field, inputClass } from "../../components/Field";
import { Segmented } from "../../components/Segmented";
import { PanelBar, SidePanel } from "../../components/SidePanel";
import { toastError, toastSuccess } from "../../components/toast";
import { josa } from "../../lib/josa";
import { isPin, PIN_ERROR, TempPinField } from "./PinDialogs";
import { Hint } from "./ui";

export const ROLE_OPTIONS = (["staff", "manager"] as const).map((r) => ({ value: r, label: ROLE_LABEL[r] }));

/** Tailscale 계정이 없는 직원을 이름·역할·임시 PIN으로 추가(AD-10). 사무실 PC에서 고를 때만 쓸 수 있다. */
export function AddStaffPanel({ onClose, onAdded, refresh }: { onClose: () => void; onAdded: (id: number, name: string, pin: string) => void; refresh: () => Promise<unknown> }) {
  const [name, setName] = useState("");
  const [role, setRole] = useState<Role>("staff");
  const [pin, setPin] = useState("");
  const [errors, setErrors] = useState<{ name?: string; pin?: string }>({});
  const [saving, setSaving] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const pinRef = useRef<HTMLInputElement>(null);

  // 적다가 다른 곳으로 가려 하면 먼저 묻는다. 추가하는 동안은 옮기지 않는다.
  const dirty = name.trim() !== "" || pin !== "" || role !== "staff";
  const leaving = useRef(false);
  const blocker = useBlocker(({ currentLocation: a, nextLocation: b }) => !leaving.current && (dirty || saving) && a.pathname !== b.pathname);
  const discarding = blocker.state === "blocked" && !saving;
  const before = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (blocker.state === "blocked" && saving) blocker.reset();
  }, [blocker, saving]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const keep = () => {
    blocker.reset?.();
    requestAnimationFrame(() => (before.current?.isConnected ? before.current : nameRef.current)?.focus());
  };
  const close = () => {
    if (saving) return;
    if (discarding) return keep();
    before.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    onClose();
  };
  const fail = (e: typeof errors) => {
    setErrors(e);
    (e.name ? nameRef : pinRef).current?.focus();
  };

  async function submit() {
    if (saving || discarding) return;
    const trimmed = name.trim();
    const found: typeof errors = {};
    if (!trimmed) found.name = "이름을 적으세요.";
    else if (trimmed.length > 40) found.name = "이름은 40자까지예요.";
    if (!isPin(pin)) found.pin = PIN_ERROR;
    if (found.name || found.pin) return fail(found);
    setSaving(true);
    try {
      const { user } = await addMainPcUser({ name: trimmed, role, pin });
      toastSuccess(`${josa(trimmed, "을/를")} ${josa(ROLE_LABEL[role], "(으)로")} 추가했어요.`);
      await refresh();
      leaving.current = true;
      onAdded(user.id, trimmed, pin);
    } catch (err) {
      if (err instanceof ApiError && err.code === "NAME_TAKEN") fail({ name: err.message });
      else if (err instanceof ApiError && err.code === "BAD_PIN") fail({ pin: err.message });
      else toastError(err);
    } finally {
      setSaving(false);
    }
  }

  return (
    <SidePanel
      title="사무실 PC 전용 직원 추가"
      description={"개인 Tailscale 계정이 없는 직원도 사무실 PC에서 이름을 고르고 PIN을 넣어 일할 수 있어요. \n기록에는 이 이름이 남아요."}
      onClose={close}
      onSubmit={() => void submit()}
      initialFocus={() => nameRef.current}
      bar={
        discarding && (
          <PanelBar title="적은 내용을 버릴까요?">
            <Button variant="danger-soft" onClick={() => blocker.proceed?.()}>
              {blocker.location?.pathname === "/admin/users" ? "버리고 닫기" : "버리고 이동"}
            </Button>
            <Button variant="primary" keys={["Esc"]} autoFocus onClick={keep}>
              계속 적기
            </Button>
          </PanelBar>
        )
      }
      footer={
        <>
          <Button keys={["Esc"]} disabled={saving} onClick={close}>
            취소
          </Button>
          <Button type="submit" variant="primary" keys={["Ctrl", "Enter"]} pending={saving}>
            추가
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-1.5">
          <Field id="staff-name" label="이름" error={errors.name}>
            <input
              ref={nameRef}
              id="staff-name"
              name="staff-name"
              autoComplete="off"
              spellCheck={false}
              maxLength={40}
              value={name}
              onChange={(e) => (setName(e.target.value), setErrors((x) => ({ ...x, name: undefined })))}
              aria-invalid={!!errors.name || undefined}
              aria-describedby={errors.name ? "staff-name-error" : "staff-name-hint"}
              className={inputClass(!!errors.name)}
            />
          </Field>
          {!errors.name && (
            <div id="staff-name-hint">
              <Hint>40자까지. 같은 이름이 있으면 구별되게 적어 주세요.</Hint>
            </div>
          )}
        </div>
        <Segmented label="역할" value={role} options={ROLE_OPTIONS} onChange={setRole} />
        <TempPinField value={pin} onChange={(v) => (setPin(v), setErrors((x) => ({ ...x, pin: undefined })))} error={errors.pin} inputRef={pinRef} />
      </div>
    </SidePanel>
  );
}
