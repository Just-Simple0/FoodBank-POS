import { useEffect, useRef, useState, type Dispatch, type ReactNode } from "react";
import { Button } from "../../components/Button";
import { cn } from "../../lib/cn";
import { formatPoints, fromTenths, isEan13, toTenths } from "../../lib/points";
import { maxQty, type CartAction, type CartLine } from "./cart";
import { useScanBurst } from "./scanBurst";

const iconButton = "w-8 px-0 pointer-coarse:h-11 pointer-coarse:w-11";

/** 담은 물건 표. original이 있으면(교환) 원래 수량과 다른 줄을 표시한다. */
export function CartTable({
  lines,
  dispatch,
  original,
  emptyText = "바코드를 찍거나 상품 이름을 적어 담으세요.",
  onBarcode,
  onEmpty,
}: {
  lines: readonly CartLine[];
  dispatch: Dispatch<CartAction>;
  original?: ReadonlyMap<string, { quantity: number; name: string }>;
  emptyText?: string;
  /** 수량 칸에 바코드가 찍혔을 때 상품 칸으로 넘긴다. */
  onBarcode?: (code: string) => void;
  /** 마지막 줄을 빼서 초점을 둘 곳이 없을 때. */
  onEmpty?: () => void;
}) {
  const tableRef = useRef<HTMLDivElement>(null);
  const removed = original ? [...original].filter(([k]) => !lines.some((l) => l.key === k)) : [];

  function remove(i: number) {
    const l = lines[i]!;
    const next = lines[i + 1] ?? lines[i - 1];
    dispatch({ type: "remove", key: l.key });
    // 누른 버튼이 사라지니 옆 줄의 빼기 버튼으로, 없으면 상품 칸으로 초점을 옮긴다.
    requestAnimationFrame(() => {
      const el = next && tableRef.current?.querySelector<HTMLElement>(`[data-remove="${next.key}"]`);
      if (el) el.focus();
      else onEmpty?.();
    });
  }

  if (lines.length === 0 && removed.length === 0) {
    return (
      <div className="rounded-panel border border-dashed border-line bg-paper/60 px-6 py-10 text-center text-ink-soft">{emptyText}</div>
    );
  }
  return (
    <div ref={tableRef} className="overflow-x-auto rounded-panel border border-line bg-paper">
      <table className="w-full min-w-[28rem] text-left">
        <caption className="sr-only">담은 물건</caption>
        <thead className="bg-husk text-sm text-ink-soft">
          <tr>
            <th scope="col" className="px-4 py-2.5 font-semibold">
              상품
            </th>
            <th scope="col" className="px-3 py-2.5 text-right font-semibold">
              점수
            </th>
            <th scope="col" className="px-3 py-2.5 text-center font-semibold">
              수량
            </th>
            <th scope="col" className="px-3 py-2.5 text-right font-semibold">
              소계
            </th>
            <th scope="col" className="w-12 px-2 py-2.5">
              <span className="sr-only">빼기</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => {
            const was = original?.get(l.key)?.quantity;
            const isNew = original !== undefined && was === undefined;
            const changed = was !== undefined && was !== l.quantity;
            return (
              <tr key={l.key} data-row={l.key} className="border-t border-line">
                <td className="max-w-[20rem] px-4 py-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-semibold" title={l.name}>
                      {l.name}
                    </span>
                    {isNew && <Mark tone="leaf">새로 담음</Mark>}
                    {changed && <Mark tone="grain">원래 {was}개</Mark>}
                  </div>
                  {l.category && <div className="truncate text-[13px] text-ink-soft">{l.category}</div>}
                </td>
                <td className="num px-3 py-2 text-right">{formatPoints(l.price)}</td>
                <td className="px-3 py-2">
                  <QtyStepper line={l} dispatch={dispatch} onBarcode={onBarcode} />
                </td>
                <td className="num px-3 py-2 text-right font-semibold">{formatPoints(fromTenths(toTenths(l.price) * l.quantity))}</td>
                <td className="px-2 py-2 text-right">
                  <Button size="sm" variant="ghost" className={iconButton} data-remove={l.key} aria-label={`${l.name} 빼기`} onClick={() => remove(i)}>
                    <span aria-hidden className="text-lg leading-none">
                      ×
                    </span>
                  </Button>
                </td>
              </tr>
            );
          })}
          {removed.map(([k, o]) => (
            <tr key={k} className="border-t border-line text-ink-faint">
              <td colSpan={5} className="px-4 py-2 text-sm">
                <span className="line-through">{o.name}</span> 원래 {o.quantity}개, 뺌
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Mark({ tone, children }: { tone: "leaf" | "grain"; children: ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex h-5 shrink-0 items-center rounded-full px-2 text-xs font-semibold",
        tone === "leaf" ? "bg-leaf-soft text-leaf-strong" : "bg-grain text-grain-ink",
      )}
    >
      {children}
    </span>
  );
}

/**
 * 수량: −/+ 는 바로, 숫자 칸은 Enter나 칸을 떠날 때 반영(글자마다 되돌리기 기록이 쌓이지 않게).
 * 한도를 넘는 수는 조용히 줄이지 않고 알린다(바코드가 잘못 찍혀 999개가 되는 일을 막는다).
 */
function QtyStepper({ line, dispatch, onBarcode }: { line: CartLine; dispatch: Dispatch<CartAction>; onBarcode?: (code: string) => void }) {
  const [draft, setDraft] = useState(String(line.quantity));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setDraft(String(line.quantity)), [line.quantity]);
  const max = maxQty(line);
  const burst = useScanBurst();
  const commit = () => {
    const v = draft.trim();
    // 칸에 있던 수 뒤에 바코드가 몰아 찍혔을 수 있다. 몰아 들어온 부분만 바코드로 본다.
    const code = isEan13(v) ? v : isEan13(burst.split(v).burst) ? burst.split(v).burst : null;
    burst.reset();
    if (code && onBarcode) {
      setDraft(String(line.quantity));
      setError(null);
      onBarcode(code);
      return;
    }
    const q = Number(v);
    if (Number.isInteger(q) && q >= 1 && q <= max) {
      setError(null);
      dispatch({ type: "setQty", key: line.key, quantity: q });
    } else {
      setDraft(String(line.quantity));
      setError(line.max !== undefined ? `원래 ${max}개까지` : `1~${max}개`);
    }
  };
  const step = (d: number) => {
    const q = line.quantity + d;
    if (q < 1 || q > max) return;
    setError(null);
    dispatch({ type: "setQty", key: line.key, quantity: q });
  };
  return (
    <div className="flex flex-col items-center">
      <div className="flex items-center justify-center gap-1">
        {/* 끝에 닿아도 disabled로 바꾸지 않는다(초점이 빠지면 바코드가 갈 곳을 잃는다). */}
        <Button
          size="sm"
          variant="secondary"
          className={iconButton}
          aria-label={`${line.name} 하나 빼기`}
          aria-disabled={line.quantity <= 1 || undefined}
          onClick={() => step(-1)}
        >
          <span aria-hidden>−</span>
        </Button>
        <input
          inputMode="numeric"
          pattern="[0-9]*"
          name={`qty-${line.key}`}
          autoComplete="off"
          aria-label={`${line.name} 수량`}
          aria-invalid={!!error || undefined}
          className={cn(
            "num h-8 w-14 rounded-ctl border bg-paper text-center focus-visible:border-leaf pointer-coarse:h-11",
            error ? "border-danger" : "border-line",
          )}
          value={draft}
          onChange={(e) => {
            const v = e.target.value.replace(/\D/g, "");
            burst.track(draft, v);
            setDraft(v);
          }}
          onFocus={(e) => e.target.select()}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            }
          }}
        />
        <Button
          size="sm"
          variant="secondary"
          className={iconButton}
          aria-label={`${line.name} 하나 더`}
          aria-disabled={line.quantity >= max || undefined}
          onClick={() => step(1)}
        >
          <span aria-hidden>+</span>
        </Button>
      </div>
      <p aria-live="polite" className="text-xs font-medium text-danger">
        {error}
      </p>
    </div>
  );
}
