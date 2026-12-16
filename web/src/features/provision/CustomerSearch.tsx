import { forwardRef, useId, useImperativeHandle, useRef, useState, type FormEvent } from "react";
import { ApiError } from "../../api/client";
import { searchCustomers, type CustomerHit } from "../../api/provision";
import { Button } from "../../components/Button";
import { Modal } from "../../components/Modal";
import { formatDay, formatPhone } from "../../lib/format";
import { inputClass } from "./Field";

export interface CustomerSearchHandle {
  focus: () => void;
}

/**
 * 고객 이름(앞부분)으로 찾기. 지원 중인 고객만 나온다.
 * 한 명이면 바로 고르고, 여럿이면 생년월일·전화번호로 고르는 창을 띄운다.
 */
export const CustomerSearch = forwardRef<
  CustomerSearchHandle,
  {
    onPick: (c: CustomerHit) => void;
    label?: string;
    buttonLabel?: string;
    /** 고른 뒤 초점을 둘 곳. 없으면 찾기 칸. */
    focusAfterPick?: () => void;
  }
>(function CustomerSearch({ onPick, label = "고객 이름", buttonLabel = "찾기", focusAfterPick }, ref) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => ({ focus: () => inputRef.current?.focus() }), []);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [choices, setChoices] = useState<CustomerHit[] | null>(null);
  const [lastQuery, setLastQuery] = useState("");
  const picked = useRef(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const term = q.trim();
    if (!term || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const hits = await searchCustomers(term);
      if (hits.length === 0) {
        setMessage(`‘${term}’(으)로 시작하는 지원 중인 고객이 없어요. 이름을 다시 확인하세요.`);
      } else if (hits.length === 1) {
        pick(hits[0]!);
      } else {
        setLastQuery(term);
        picked.current = false;
        setChoices(hits);
      }
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : "고객을 찾지 못했어요. 잠시 뒤 다시 시도하세요.");
    } finally {
      setBusy(false);
    }
  }

  function pick(c: CustomerHit) {
    picked.current = true;
    setChoices(null);
    setQ("");
    onPick(c);
  }

  return (
    <>
      <form onSubmit={submit} role="search" aria-label={label} className="flex gap-2">
        <label htmlFor={id} className="sr-only">
          {label}
        </label>
        <input
          ref={inputRef}
          id={id}
          name="customer-name"
          autoComplete="off"
          spellCheck={false}
          placeholder={`${label}(앞부분)…`}
          aria-describedby={message ? `${id}-msg` : undefined}
          className={inputClass(false, "min-w-0 flex-1")}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setMessage(null);
          }}
        />
        <Button type="submit" variant="secondary" pending={busy}>
          {buttonLabel}
        </Button>
      </form>
      <p id={`${id}-msg`} aria-live="polite" className="text-sm font-medium text-ink-soft [&:not(:empty)]:mt-2">
        {message}
      </p>
      <Modal
        open={choices !== null}
        onOpenChange={(o) => !o && setChoices(null)}
        title={`‘${lastQuery}’ 고객 ${choices?.length ?? 0}명`}
        description="생년월일과 전화번호로 맞는 분을 고르세요."
        className="w-[min(92vw,34rem)]"
        restoreFocus={() => (picked.current && focusAfterPick ? focusAfterPick() : inputRef.current?.focus())}
      >
        <ul
          className="-mx-2 grid gap-1"
          onKeyDown={(e) => {
            // ↑↓로 고를 분을 옮긴다(예전 앱과 같음). Enter·Space는 버튼이 받는다.
            if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
            const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button")];
            const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
            const next = e.key === "ArrowDown" ? (i + 1) % buttons.length : (i <= 0 ? buttons.length : i) - 1;
            e.preventDefault();
            buttons[next]?.focus();
          }}
        >
          {choices?.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                onClick={() => pick(c)}
                className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-0.5 rounded-ctl px-3 py-2.5 text-left transition-colors duration-150 ease-out hover:bg-leaf-soft focus-visible:bg-leaf-soft"
              >
                <span className="truncate font-semibold">
                  {c.name}
                  {c.gender && <span className="ml-1.5 text-sm font-medium text-ink-soft">{c.gender}</span>}
                </span>
                <span className="num text-sm text-ink-soft">{formatDay(c.birth)}</span>
                <span className="truncate text-sm text-ink-soft">{c.region1 || "-"}</span>
                <span className="num text-sm text-ink-soft">{formatPhone(c.phone)}</span>
              </button>
            </li>
          ))}
        </ul>
        {choices?.length === 20 && <p className="mt-3 text-sm text-ink-soft">20명까지만 보여요. 이름을 더 적어 좁히세요.</p>}
      </Modal>
    </>
  );
});
