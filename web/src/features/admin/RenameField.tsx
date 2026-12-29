import { useEffect, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import { Button } from "../../components/Button";
import { Field, inputClass } from "../../components/Field";
import { toastError, toastSuccess } from "../../components/toast";

/** 직원과 PC 이름의 가장 긴 길이. */
export const NAME_MAX = 40;
/** 서버와 같게: 앞뒤 빈칸을 떼고 사이의 빈칸은 하나로. */
export const tidyName = (s: string) => s.replace(/\s+/g, " ").trim();

/** 판 안에서 바로 고치는 이름 칸(직원, PC). 바뀐 때만 저장할 수 있고, 겹치는 이름이면 칸 아래에 알린다. onDirty는 저장하지 않은 것이 있는지 알린다. */
export function RenameField({ id, name, disabled = false, onSave, onDirty }: { id: string; name: string; disabled?: boolean; onSave: (next: string) => Promise<unknown>; onDirty: (dirty: boolean) => void }) {
  const [value, setValue] = useState(name);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  // 다른 책임자가 바꾼 이름을 따라간다. 고치는 중이면 적던 것을 지킨다.
  const saved = useRef(name);
  useEffect(() => {
    const was = saved.current;
    saved.current = name;
    setValue((v) => (v === was ? name : v));
  }, [name]);
  const next = tidyName(value);
  const changed = next !== "" && next !== name;
  const report = useRef(onDirty);
  useEffect(() => {
    report.current = onDirty;
  });
  useEffect(() => report.current(changed), [changed]);

  async function save() {
    if (saving || disabled || !changed) return;
    setSaving(true);
    try {
      await onSave(next);
      setValue(next);
      toastSuccess("이름을 바꿨어요.");
    } catch (err) {
      if (err instanceof ApiError && err.code === "NAME_TAKEN") setError(err.message);
      else toastError(err);
    }
    setSaving(false);
    ref.current?.focus();
  }

  return (
    <Field id={id} label="이름" error={error}>
      <form
        noValidate
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <input
          ref={ref}
          id={id}
          name={id}
          autoComplete="off"
          spellCheck={false}
          maxLength={NAME_MAX}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError(undefined);
          }}
          aria-invalid={!!error || undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          className={inputClass(!!error)}
        />
        <Button type="submit" className="h-11.5!" disabled={!changed || disabled} pending={saving}>
          이름 저장
        </Button>
      </form>
    </Field>
  );
}
