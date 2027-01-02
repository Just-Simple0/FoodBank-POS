import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type ReactNode } from "react";
import { Button, IconButton } from "../../components/Button";
import { CategoryTag } from "../../components/CategoryTag";
import { EmptyState } from "../../components/EmptyState";
import { Icon } from "../../components/Icon";
import { Tag } from "../../components/Tag";
import { categoryColor } from "../../lib/category";
import { cn } from "../../lib/cn";
import { DUR, EASE_MOVE, leaveRow, play, TINT } from "../../lib/motion";
import { formatPoints, fromTenths, isEan13, toTenths, type Violation } from "../../lib/points";
import { maxQty, type Cart, type CartAction, type CartLine } from "./cart";
import { KeyHint } from "./CustomerSearch";
import { isOverLine } from "./limits";
import { useScanBurst } from "./scanBurst";
import { useChangeEffect } from "../../lib/useChangeEffect";

const headCell = "h-[42px] px-4 text-[13px] font-bold whitespace-nowrap text-mut";
const cell = "h-[50px] border-t border-line2 px-4 py-1.5";
/** 좁은 창에서 먼저 감추는 칸(점수 하나는 소계로 알 수 있다). */
const priceCell = "w-20 @max-[560px]:hidden touch:@max-[640px]:hidden";
/** 소계 칸. 세로로 세운 태블릿에서는 빼기 단추가 보이게 자리를 내주고, 소계는 상품 이름 옆에 적는다. */
const sumCell = "touch:@max-[474px]:hidden";

/**
 * 담은 물품 표. 기둥의 남은 높이를 채우고 안에서만 넘긴다. 아래에 되돌리기·다시 하기와 비우기(교환은 원래대로).
 * original이 있으면(교환) 원래와 달라진 줄에 '원래 → 지금' 개수를 붙이고, 뺀 줄은 그은 채 그 자리에 남겨 다시 넣을 수 있게 한다.
 */
export function CartTable({
  cart,
  dispatch,
  violations,
  original,
  seen,
  categories,
  added,
  remote,
  onBarcode,
  onLostFocus,
}: {
  cart: Pick<Cart, "lines"> & { past: readonly unknown[]; future: readonly unknown[] };
  dispatch: Dispatch<CartAction>;
  violations: readonly Violation[];
  original?: readonly CartLine[];
  /** 기록을 누를 때 보던 줄(그사이 남이 바꿔 다시 물을 때). 달라진 줄에 '원래 → 지금' 개수를 붙이고, 빠진 줄은 그은 채 보인다. */
  seen?: readonly CartLine[];
  /** 분류마다 색을 쓸 자리. 점수 상자와 같은 것을 준다. */
  categories: readonly string[];
  /** 다른 PC에서 담은 줄. 담을 때마다 n이 커진다. 물들기만 하고, 보던 자리(스크롤)와 초점은 그대로 둔다. */
  remote?: { n: number; lines: readonly string[] };
  /** 방금 담은 줄. 담을 때마다 새 객체로 준다(같은 상품을 또 담아도 다시 번쩍인다). */
  added?: { key: string } | null;
  /** 수량 칸에 바코드가 찍혔을 때 상품 칸으로 넘긴다. */
  onBarcode: (code: string) => void;
  /** 누른 단추가 사라지거나 꺼져 초점을 둘 곳이 없을 때(상품 칸으로). */
  onLostFocus: () => void;
}) {
  const tableRef = useRef<HTMLDivElement>(null);
  const { lines } = cart;
  // 교환은 원래 차례를 지킨다: 뺀 줄도 제자리에, 새로 담은 줄은 그 뒤에.
  const from = original ?? seen;
  const rows: { line: CartLine; was?: number; gone?: boolean }[] = from
    ? [
        ...from.map((o) => {
          const now = lines.find((l) => l.key === o.key);
          return { line: now ?? o, was: o.quantity, gone: !now };
        }),
        ...lines.filter((l) => !from.some((o) => o.key === l.key)).map((line) => ({ line, was: 0 })),
      ]
    : lines.map((line) => ({ line }));

  const rowOf = (key: string) => tableRef.current?.querySelector<HTMLElement>(`[data-row="${key}"]`);
  // 담은 줄은 보이는 곳까지 넘기고 바탕을 한 번 번쩍인다. 담은 것이 그려진 바로 그때라 앞 장면이 끼지 않는다.
  useLayoutEffect(() => {
    const row = added && rowOf(added.key);
    if (!row) return;
    row.scrollIntoView?.({ block: "nearest", inline: "start" });
    play(row, TINT, DUR.tint);
  }, [added]);
  const seenRemote = useRef(remote?.n ?? 0);
  useLayoutEffect(() => {
    if (!remote || remote.n === seenRemote.current) return;
    seenRemote.current = remote.n;
    // 남이 담은 것은 보고 있지 않을 수 있어 내 것보다 조금 더 오래.
    for (const key of remote.lines) play(rowOf(key), TINT, DUR.saved);
  }, [remote]);
  // 새로 생긴 줄은 툭 나타나지 않고 스며 나온다. 이미 있던 줄에 수량만 더할 때는 바탕만 바뀐다.
  const known = useRef<Set<string> | null>(null);
  useLayoutEffect(() => {
    const was = known.current;
    known.current = new Set(lines.map((l) => l.key));
    if (was) for (const l of lines) if (!was.has(l.key)) for (const td of rowOf(l.key)?.children ?? []) play(td, [{ opacity: 0 }, { opacity: 1 }], DUR.base);
  }, [lines]);

  // 줄을 빼면 그 줄은 바로 없어지고 옅어지는 그림만 남으며, 아래 줄들이 있던 자리에서 올라와 채운다.
  const before = useRef<Map<string, number> | null>(null);
  const tops = () => new Map([...(tableRef.current?.querySelectorAll<HTMLElement>("[data-row]") ?? [])].map((r) => [r.dataset.row!, r.getBoundingClientRect().top]));
  useLayoutEffect(() => {
    const was = before.current;
    before.current = null;
    if (!was) return;
    for (const [key, top] of tops()) {
      const dy = (was.get(key) ?? top) - top;
      if (Math.abs(dy) > 0.5) play(rowOf(key), [{ transform: `translateY(${dy}px)` }, { transform: "none" }], DUR.move, EASE_MOVE);
    }
  }, [lines]);

  const fadeAway = (key: string) => {
    if (!original) leaveRow(rowOf(key));
  };

  function focusLater(selector: string | null) {
    requestAnimationFrame(() => {
      const el = selector && tableRef.current?.querySelector<HTMLElement>(selector);
      if (el) el.focus();
      else onLostFocus();
    });
  }
  function remove(l: CartLine) {
    // 담은 차례(lines)가 아니라 보이는 차례로 옆 줄을 찾는다. 교환에서 뺐다 다시 넣은 줄은 둘이 다르다.
    const shown = rows.filter((r) => !r.gone).map((r) => r.line);
    const i = shown.indexOf(l);
    const next = shown[i + 1] ?? shown[i - 1];
    before.current = tops();
    fadeAway(l.key);
    dispatch({ type: "remove", key: l.key });
    // 누른 단추가 사라지니, 교환은 그 자리의 '다시 넣기'로, 제공은 옆 줄의 빼기로, 없으면 상품 칸으로 초점을 옮긴다.
    if (original?.some((o) => o.key === l.key)) focusLater(`[data-restore="${l.key}"]`);
    else focusLater(next ? `[data-remove="${next.key}"]` : null);
  }
  function restore(l: CartLine) {
    dispatch({ type: "add", line: l, quantity: l.quantity });
    focusLater(`[data-remove="${l.key}"]`);
  }

  const history = cart.past.length > 0 || cart.future.length > 0;
  return (
    <div ref={tableRef} className="@container flex min-h-[180px] flex-1 flex-col overflow-hidden rounded-panel bg-surface shadow-card">
      {rows.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center">
          <EmptyState title="담긴 물품이 없어요">바코드를 찍거나 상품 이름을 치면 여기에 담겨요.</EmptyState>
        </div>
      ) : (
        // 줄이 늘어 스크롤 막대가 생겨도 칸이 밀리지 않게, 표는 늘 상자 폭(100cqw)이고 막대는 맨 끝 칸의 빈자리(15px)를 덮는다.
        // 막대 자리를 비워 두면(scrollbar-gutter) 줄의 바탕색이 그 앞에서 끊긴다.
        <div className="relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain bg-[linear-gradient(var(--surface2)_42px,transparent_42px)] @max-[475px]:overflow-x-auto">
          {/* 숫자 칸 폭은 정해 두고 남는 폭은 모두 상품 칸이 쓴다. 꼬리표가 붙거나 물품을 담아도 숫자가 좌우로 움직이지 않는다.
              좁아지면 점수를(태블릿에서는 소계도) 숨기고, 그보다 좁으면 상품 이름이 사라지지 않게 최소 폭을 두고 옆으로 넘긴다. */}
          <table className="w-[100cqw] min-w-[475px] touch:min-w-[360px] table-fixed border-separate border-spacing-0 text-left text-[14.5px]">
            <caption className="sr-only">담은 물품</caption>
            <thead className="sticky top-0 z-10 bg-surface2">
              <tr>
                <th scope="col" className={headCell}>
                  상품
                </th>
                <th scope="col" className={cn(headCell, priceCell, "text-right")}>
                  점수
                </th>
                <th scope="col" className={cn(headCell, "w-36 touch:w-44")}>
                  수량
                </th>
                <th scope="col" className={cn(headCell, sumCell, "w-27 text-right")}>
                  소계
                </th>
                <th scope="col" className="w-[71px] pr-[23px] pl-2">
                  <span className="sr-only">빼기</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ line: l, was, gone }) => {
                const over = !gone && isOverLine(l, violations);
                const now = gone ? 0 : l.quantity;
                return (
                  <tr key={l.key} data-row={l.key} className={gone ? "bg-surface3 text-mut" : over ? "bg-warnbg2" : undefined}>
                    <td className={cell}>
                      <span className="flex flex-wrap items-center gap-x-[9px] gap-y-1">
                        {gone ? <s>{l.name}</s> : <b className="font-semibold">{l.name}</b>}
                        <span className="num hidden text-[13px] text-mut touch:@max-[474px]:inline">{formatPoints(fromTenths(toTenths(l.price) * now))}점</span>
                        <CategoryTag name={l.category} color={categoryColor(l.category, categories)} />
                        {over && <Tag tone="red">한도 넘음</Tag>}
                        {was !== undefined && was !== now && (
                          <Tag tone={gone ? "neutral" : was === 0 ? "green" : "yellow"} className="num">
                            {was}개 → {now}개
                          </Tag>
                        )}
                      </span>
                    </td>
                    <td className={cn(cell, priceCell, "num text-right")}>{formatPoints(l.price)}</td>
                    <td className={cell}>{gone ? <span className="num text-mut">0</span> : <QtyStepper line={l} dispatch={dispatch} onBarcode={onBarcode} />}</td>
                    <td className={cn(cell, sumCell, "num text-right whitespace-nowrap", !gone && "font-bold")}>
                      {formatPoints(fromTenths(toTenths(l.price) * now))}점
                    </td>
                    <td className={cn(cell, "pr-[23px] pl-2 text-right")}>
                      {gone && !original ? null : gone ? (
                        <IconButton icon="undo" label={`${l.name} 다시 넣기`} data-restore={l.key} onClick={() => restore(l)} />
                      ) : (
                        <IconButton icon="x" label={`${l.name} 빼기`} data-remove={l.key} onClick={() => remove(l)} />
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {(rows.length > 0 || history) && (
        <Foot onLostFocus={onLostFocus}>
          <Button size="sm" variant="quiet" icon="undo" onClick={() => dispatch({ type: "undo" })} disabled={!cart.past.length}>
            되돌리기
          </Button>
          <Button size="sm" variant="quiet" icon="redo" onClick={() => dispatch({ type: "redo" })} disabled={!cart.future.length}>
            다시 하기
          </Button>
          {original ? (
            <Button size="sm" variant="quiet" icon="refresh" onClick={() => dispatch({ type: "reset", lines: [...original] })} disabled={sameLines(original, lines)}>
              원래대로
            </Button>
          ) : (
            <Button size="sm" variant="quiet" onClick={() => dispatch({ type: "clear" })} disabled={!lines.length}>
              모두 비우기
            </Button>
          )}
        </Foot>
      )}
    </div>
  );
}

/** 품목과 수량이 같은지(차례는 보지 않는다). */
export function sameLines(a: readonly CartLine[], b: readonly CartLine[]) {
  if (a.length !== b.length) return false;
  const m = new Map(a.map((l) => [l.key, l.quantity]));
  return b.every((l) => m.get(l.key) === l.quantity);
}

function Foot({ children, onLostFocus }: { children: ReactNode; onLostFocus: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  // 누른 단추가 더 할 일이 없어 꺼지면(모두 비움, 끝까지 되돌림) 초점이 사라지지 않게 상품 칸으로.
  useEffect(() => {
    const el = document.activeElement;
    if (el instanceof HTMLButtonElement && el.disabled && !el.closest("fieldset:disabled") && ref.current?.contains(el)) onLostFocus();
  });
  return (
    <div ref={ref} className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 border-t border-line py-2 pr-4 pl-3 text-[13.5px]">
      <div className="flex items-center gap-1">{children}</div>
      <div aria-hidden className="flex items-center gap-2 text-[12.5px] text-mut @max-[560px]:hidden touch:hidden">
        <KeyHint keys={["Ctrl", "Z"]}>되돌리기</KeyHint>·<KeyHint keys={["Ctrl", "Enter"]}>기록</KeyHint>
      </div>
    </div>
  );
}

/**
 * 수량: −/+ 는 바로, 숫자 칸은 Enter나 칸을 떠날 때 반영(글자마다 되돌리기 기록이 쌓이지 않게).
 * 한도를 넘는 수는 조용히 줄이지 않고 알린다(바코드가 잘못 찍혀 999개가 되는 일을 막는다).
 */
function QtyStepper({ line, dispatch, onBarcode }: { line: CartLine; dispatch: Dispatch<CartAction>; onBarcode: (code: string) => void }) {
  const [draft, setDraft] = useState(String(line.quantity));
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const shown = useRef(line.quantity);
  useChangeEffect(() => {
    const was = String(shown.current);
    shown.current = line.quantity;
    // 치는 중에 다른 PC에서 수량을 바꿔도 치던 수는 그대로 둔다. 칸을 떠나면 친 수가 된다.
    setDraft((d) => (document.activeElement === input.current && d !== was ? d : String(line.quantity)));
  }, [line.quantity]);
  const max = maxQty(line);
  const burst = useScanBurst();
  const commit = () => {
    const v = draft.trim();
    // 칸에 있던 수 뒤에 바코드가 몰아 찍혔을 수 있다. 몰아 들어온 부분만 바코드로 본다.
    const code = isEan13(v) ? v : isEan13(burst.split(v).burst) ? burst.split(v).burst : null;
    burst.reset();
    if (code) {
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
    <div className="flex flex-col items-start">
      <div className={cn("inline-flex h-[34px] touch:h-11 items-center rounded-[10px] bg-btn px-0.5", error && "shadow-[inset_0_0_0_1.5px_var(--red)]")}>
        {/* 끝에 닿아도 disabled로 바꾸지 않는다(초점이 빠지면 바코드가 갈 곳을 잃는다). */}
        <Step icon="minus" label={`${line.name} 하나 빼기`} end={line.quantity <= 1} onClick={() => step(-1)} />
        <input
          ref={input}
          inputMode="numeric"
          pattern="[0-9]*"
          name={`qty-${line.key}`}
          autoComplete="off"
          aria-label={`${line.name} 수량`}
          aria-invalid={!!error || undefined}
          // 화면 키보드가 올라와 칸을 위로 올릴 때 표의 제목 줄에 가려지지 않게.
          className="num h-[30px] touch:h-10 touch:scroll-mt-[52px] w-10 rounded-key bg-transparent text-center font-bold hover:bg-surface focus:bg-surface"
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
            } else if (e.key === "Escape" && !e.nativeEvent.isComposing && (error || draft !== String(line.quantity))) {
              // 치던 수를 버리고 담겨 있던 수로. 이 Esc가 등록 칸이나 확인 띠까지 닫지는 않게.
              e.preventDefault();
              burst.reset();
              setDraft(String(line.quantity));
              setError(null);
            }
          }}
        />
        <Step icon="plus" label={`${line.name} 하나 더`} end={line.quantity >= max} onClick={() => step(1)} />
      </div>
      <p aria-live="polite" className="text-[12.5px] font-semibold text-red">
        {error}
      </p>
    </div>
  );
}

function Step({ icon, label, end, onClick }: { icon: "minus" | "plus"; label: string; end: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-disabled={end || undefined}
      onClick={onClick}
      className={cn("inline-flex size-[30px] touch:size-11 shrink-0 items-center justify-center rounded-ctl-sm transition-colors duration-150 ease-out", end ? "text-dis" : "text-forest hover:bg-btnp")}
    >
      <Icon name={icon} />
    </button>
  );
}
