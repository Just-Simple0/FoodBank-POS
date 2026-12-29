import { useId, useState } from "react";
import { Button } from "../../components/Button";
import { Modal } from "../../components/Modal";
import { formatDay, todayKst } from "../../lib/format";
import { inputClass } from "../../components/Field";
import { addDays } from "../stats/periods";
import { useChangeEffect } from "../../lib/useChangeEffect";

/** 임박 기준일(예전 앱과 같음): 제과류·음료수는 20일, 식료품·생필품은 30일 뒤. */
export const SNACK_DRINK_DAYS = 20;
export const FOOD_DAILY_DAYS = 30;
/** 사용자 지정 계산에서 더할 수 있는 일수(10년). */
export const MAX_CUSTOM_DAYS = 3650;

const validDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);

/** 날짜 계산기(예전 앱의 '날짜 계산기' 창). 기준 날짜에서 20일·30일, 원하는 일수 뒤의 날짜를 보여 준다. */
export function ExpiryDialog({
  open,
  onOpenChange,
  restoreFocus,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  restoreFocus?: () => void;
}) {
  const id = useId();
  const [base, setBase] = useState(() => todayKst());
  const [days, setDays] = useState("");
  const [custom, setCustom] = useState<{ ok: true; day: string } | { ok: false; error: string } | null>(null);

  // 열 때마다 오늘로(예전 앱과 같음). 사용자 지정 결과는 비운다.
  useChangeEffect(() => {
    if (open) {
      setBase(todayKst());
      setCustom(null);
    }
  }, [open]);

  const ok = validDay(base);
  const calc = () => {
    const n = Number(days);
    if (!ok) return setCustom({ ok: false, error: "기준 날짜를 골라 주세요." });
    if (days.trim() === "" || !Number.isInteger(n) || n < 0 || n > MAX_CUSTOM_DAYS) {
      return setCustom({ ok: false, error: `더할 일수를 0에서 ${formatNumber(MAX_CUSTOM_DAYS)} 사이의 정수로 적어 주세요.` });
    }
    setCustom({ ok: true, day: addDays(base, n) });
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      restoreFocus={restoreFocus}
      title="날짜 계산기"
      description="기준 날짜를 골라 며칠 뒤가 언제인지 계산해요."
      footer={<Button onClick={() => onOpenChange(false)}>닫기</Button>}
    >
      <label htmlFor={`${id}-base`} className="mb-1.5 block text-sm font-semibold">
        기준 날짜
      </label>
      <div className="flex gap-2">
        <input
          id={`${id}-base`}
          type="date"
          value={base}
          onChange={(e) => {
            setBase(e.target.value);
            setCustom(null);
          }}
          className={inputClass(!ok, "num w-44")}
          aria-invalid={!ok || undefined}
        />
        <Button
          variant="quiet"
          onClick={() => {
            setBase(todayKst());
            setCustom(null);
          }}
        >
          오늘
        </Button>
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-3">
        <Result label={`제과/음료 (+${SNACK_DRINK_DAYS}일)`} day={ok ? addDays(base, SNACK_DRINK_DAYS) : null} />
        <Result label={`식료/생필 (+${FOOD_DAILY_DAYS}일)`} day={ok ? addDays(base, FOOD_DAILY_DAYS) : null} />
      </dl>

      <details className="mt-4 rounded-ctl border border-line px-4 py-3">
        <summary className="cursor-pointer text-sm font-semibold">사용자 지정 계산</summary>
        <form
          noValidate
          className="mt-3 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            calc();
          }}
        >
          <div>
            <label htmlFor={`${id}-days`} className="mb-1.5 block text-sm font-semibold">
              더할 일수
            </label>
            <input
              id={`${id}-days`}
              type="number"
              inputMode="numeric"
              min={0}
              max={MAX_CUSTOM_DAYS}
              step={1}
              autoComplete="off"
              placeholder="예: 45…"
              value={days}
              onChange={(e) => {
                setDays(e.target.value);
                setCustom(null);
              }}
              className={inputClass(custom?.ok === false, "num w-32")}
              aria-invalid={custom?.ok === false || undefined}
              aria-describedby={`${id}-custom`}
            />
          </div>
          <Button type="submit">계산</Button>
        </form>
        <p id={`${id}-custom`} aria-live="polite" className={custom?.ok === false ? "mt-2 text-sm text-red" : "num mt-2 font-bold"}>
          {custom === null ? "" : custom.ok ? formatDay(custom.day) : custom.error}
        </p>
      </details>
    </Modal>
  );
}

function Result({ label, day }: { label: string; day: string | null }) {
  return (
    <div className="rounded-ctl bg-chip/60 px-4 py-3">
      <dt className="text-sm text-mut">{label}</dt>
      <dd className="num mt-1 text-lg font-bold">{day ? formatDay(day) : "-"}</dd>
    </div>
  );
}

const formatNumber = (n: number) => n.toLocaleString("ko-KR");
