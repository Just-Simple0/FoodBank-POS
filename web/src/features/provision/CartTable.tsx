import { useEffect, useState, type Dispatch, type ReactNode } from "react";
import { Button } from "../../components/Button";
import { cn } from "../../lib/cn";
import { formatPoints, fromTenths, toTenths } from "../../lib/points";
import { MAX_QTY, type CartAction, type CartLine } from "./cart";

/** 담은 물건 표. original이 있으면(교환) 원래 수량과 다른 줄을 표시한다. */
export function CartTable({
  lines,
  dispatch,
  original,
  emptyText = "바코드를 찍거나 상품 이름을 적어 담으세요.",
}: {
  lines: readonly CartLine[];
  dispatch: Dispatch<CartAction>;
  original?: ReadonlyMap<string, { quantity: number; name: string }>;
  emptyText?: string;
}) {
  const removed = original ? [...original].filter(([k]) => !lines.some((l) => l.key === k)) : [];
  if (lines.length === 0 && removed.length === 0) {
    return (
      <div className="rounded-panel border border-dashed border-line bg-paper/60 px-6 py-10 text-center text-ink-soft">{emptyText}</div>
    );
  }
  return (
    <div className="overflow-x-auto rounded-panel border border-line bg-paper">
      <table className="w-full min-w-[36rem] text-left">
        <caption className="sr-only">담은 물건</caption>
        <thead className="bg-husk text-sm text-ink-soft">
          <tr>
            <th scope="col" className="px-4 py-2.5 font-semibold">
              상품
            </th>
            <th scope="col" className="px-3 py-2.5 font-semibold">
              분류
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
          {lines.map((l) => {
            const was = original?.get(l.key)?.quantity;
            const isNew = original !== undefined && was === undefined;
            const changed = was !== undefined && was !== l.quantity;
            return (
              <tr key={l.key} className="border-t border-line">
                <td className="max-w-[18rem] px-4 py-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-semibold">{l.name}</span>
                    {isNew && <Mark tone="leaf">새로 담음</Mark>}
                    {changed && <Mark tone="grain">원래 {was}개</Mark>}
                  </div>
                </td>
                <td className="px-3 py-2 text-ink-soft">{l.category || "-"}</td>
                <td className="num px-3 py-2 text-right">{formatPoints(l.price)}</td>
                <td className="px-3 py-2">
                  <QtyStepper line={l} dispatch={dispatch} />
                </td>
                <td className="num px-3 py-2 text-right font-semibold">{formatPoints(fromTenths(toTenths(l.price) * l.quantity))}</td>
                <td className="px-2 py-2 text-right">
                  <Button
                    size="sm"
                    variant="ghost"
                    className="w-8 px-0"
                    aria-label={`${l.name} 빼기`}
                    onClick={() => dispatch({ type: "remove", key: l.key })}
                  >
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
              <td colSpan={6} className="px-4 py-2 text-sm">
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

/** 수량: −/+ 는 바로, 숫자 칸은 Enter나 칸을 떠날 때 반영(글자마다 되돌리기 기록이 쌓이지 않게). */
function QtyStepper({ line, dispatch }: { line: CartLine; dispatch: Dispatch<CartAction> }) {
  const [draft, setDraft] = useState(String(line.quantity));
  useEffect(() => setDraft(String(line.quantity)), [line.quantity]);
  const commit = () => {
    const q = Number(draft);
    if (Number.isInteger(q) && q >= 1) dispatch({ type: "setQty", key: line.key, quantity: q });
    else setDraft(String(line.quantity));
  };
  return (
    <div className="flex items-center justify-center gap-1">
      <Button
        size="sm"
        variant="secondary"
        className="w-8 px-0"
        aria-label={`${line.name} 하나 빼기`}
        disabled={line.quantity <= 1}
        onClick={() => dispatch({ type: "setQty", key: line.key, quantity: line.quantity - 1 })}
      >
        <span aria-hidden>−</span>
      </Button>
      <input
        type="number"
        inputMode="numeric"
        min={1}
        max={MAX_QTY}
        name={`qty-${line.key}`}
        autoComplete="off"
        aria-label={`${line.name} 수량`}
        className="num h-8 w-14 rounded-ctl border border-line bg-paper text-center focus-visible:border-leaf"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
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
        className="w-8 px-0"
        aria-label={`${line.name} 하나 더`}
        disabled={line.quantity >= MAX_QTY}
        onClick={() => dispatch({ type: "setQty", key: line.key, quantity: line.quantity + 1 })}
      >
        <span aria-hidden>+</span>
      </Button>
    </div>
  );
}
