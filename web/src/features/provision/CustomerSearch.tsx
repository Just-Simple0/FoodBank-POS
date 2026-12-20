import { forwardRef, useId, useImperativeHandle, useRef, useState, type FormEvent } from "react";
import { ApiError } from "../../api/client";
import { searchCustomers, type CustomerHit } from "../../api/provision";
import { Button } from "../../components/Button";
import { Modal } from "../../components/Modal";
import { formatDay, formatPhone } from "../../lib/format";
import { cn } from "../../lib/cn";
import { inputClass } from "../../components/Field";
import { josa } from "../../lib/josa";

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
    /** 고른 고객을 받는다. 받을 수 없으면 그 까닭(글)을 돌려주고, 찾기 칸에 안내로 뜬다. */
    /**
     * 고른 고객을 받는다. 막을 까닭이 있으면 문구를 돌려준다.
     * 기다리는 동안 찾기 칸이 바뀌었는지 isCurrent()로 확인하고, 바뀌었으면 아무것도 하지 않는다.
     */
    onPick: (c: CustomerHit, isCurrent: () => boolean) => void | string | Promise<void | string>;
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
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [choices, setChoices] = useState<CustomerHit[] | null>(null);
  const [lastQuery, setLastQuery] = useState("");
  const picked = useRef(false);
  // 고르기 요청 번호. 창을 닫거나 찾기 칸을 고치면 올려서, 늦게 온 옛 답이 고객을 넣지 못하게 한다.
  const pickSeq = useRef(0);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const term = q.trim();
    if (!term || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const hits = await searchCustomers(term);
      // 찾는 사이 이름을 고쳤으면 옛 결과는 버린다(다른 고객이 대기에 들어가지 않게).
      if (inputRef.current?.value.trim() !== term) return;
      if (hits.length === 0) {
        setMessage({ text: `${josa(`‘${term}’`, "(으)로")} 시작하는 지원 중인 고객이 없어요. 이름을 다시 확인하세요.` });
      } else if (hits.length === 1) {
        await pick(hits[0]!, term);
      } else {
        setLastQuery(term);
        picked.current = false;
        setChoices(hits);
      }
    } catch (err) {
      if (inputRef.current?.value.trim() !== term) return;
      setMessage({ text: err instanceof ApiError ? err.message : "고객을 찾지 못했어요. 잠시 뒤 다시 시도하세요.", error: true });
    } finally {
      setBusy(false);
    }
  }

  /** 받아들여지면 칸을 비우고, 막히면(이번 달에 이미 받음 등) 까닭을 보여 주고 찾기 칸에 남는다. */
  async function pick(c: CustomerHit, term?: string) {
    // 바로 찾은 한 명이면 찾기 칸이 그대로인지도 본다(목록에서 고를 때는 창이 칸을 가린다).
    const seq = ++pickSeq.current;
    const isCurrent = () => seq === pickSeq.current && (term === undefined || inputRef.current?.value.trim() === term);
    setBusy(true);
    let refused: string | void;
    try {
      refused = await onPick(c, isCurrent);
    } finally {
      setBusy(false);
    }
    if (!isCurrent()) return;
    picked.current = !refused;
    setChoices(null);
    if (refused) {
      setMessage({ text: refused, error: true });
      inputRef.current?.select();
      return;
    }
    setQ("");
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
            pickSeq.current++;
          }}
        />
        <Button type="submit" variant="secondary" pending={busy}>
          {buttonLabel}
        </Button>
      </form>
      <p
        id={`${id}-msg`}
        aria-live="polite"
        className={cn("text-sm font-medium [&:not(:empty)]:mt-2", message?.error ? "text-red" : "text-mut")}
      >
        {message?.text}
      </p>
      <Modal
        open={choices !== null}
        onOpenChange={(o) => {
          if (o) return;
          // 고르는 답을 기다리는 중에 닫으면 그 고르기는 없던 일로 한다.
          pickSeq.current++;
          setChoices(null);
        }}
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
                onClick={() => void pick(c)}
                disabled={busy}
                className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-0.5 rounded-ctl px-3 py-2.5 text-left transition-colors duration-150 ease-out hover:bg-mint focus-visible:bg-mint"
              >
                <span className="truncate font-semibold">
                  {c.name}
                  {c.gender && <span className="ml-1.5 text-sm font-medium text-mut">{c.gender}</span>}
                </span>
                <span className="num text-sm text-mut">{formatDay(c.birth)}</span>
                <span className="truncate text-sm text-mut">{c.region1 || "-"}</span>
                <span className="num text-sm text-mut">{formatPhone(c.phone)}</span>
              </button>
            </li>
          ))}
        </ul>
        {choices?.length === 20 && <p className="mt-3 text-sm text-mut">20명까지만 보여요. 이름을 더 적어 좁히세요.</p>}
      </Modal>
    </>
  );
});
