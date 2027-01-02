import { useEffect, useRef } from "react";
import { categoryColor } from "../lib/category";
import { cn } from "../lib/cn";
import { formatPoints, POINT_LIMIT } from "../lib/points";

export interface PointPart {
  category: string;
  /** 분류 색(lib/category.ts). */
  color: string;
  points: number;
  /** 이 분류에서 한도를 넘긴 물품의 점수와 개수. 그 점수만큼 칸에 빨간 빗금을 긋고 범례에 'n개 넘음'을 붙인다. */
  over?: { points: number; count: number };
  /** 교환으로 늘어난 만큼 이 분류에 더 담은 점수. 하나라도 있으면 맨 뒤 칸이 아니라 이 분류의 칸에 빗금을 긋는다. */
  added?: number;
}

/** 같은 분류를 모으고 0점은 뺀다(처음 나온 차례대로). slots는 분류마다 색을 쓸 자리. */
export function sumByCategory(lines: readonly { category: string; price: number; quantity: number }[], slots: readonly string[]): PointPart[] {
  const m = new Map<string, number>();
  for (const l of lines) m.set(l.category, (m.get(l.category) ?? 0) + l.price * l.quantity);
  return [...m].filter(([, p]) => p > 0).map(([category, points]) => ({ category, color: categoryColor(category, slots), points }));
}

/** plain: 그대로, over: 분류 한도를 넘긴 물품, added: 교환으로 원래보다 늘어난 점수 */
type Kind = "plain" | "over" | "added";
interface Bit {
  category: string;
  color: string;
  /** 칸에서 차지하는 폭(0~1) */
  w: number;
  kind: Kind;
  /** 앞 조각과 분류가 다르다. diff: 한 칸 안에서 색이 바뀜, same: 색이 같아(분류가 아주 많을 때) 칸이 나뉘어도 가려지지 않음. */
  seam?: "diff" | "same";
}
/** 넘은 칸은 한 줄(10칸)까지만 그린다. 점수·수량을 크게 잘못 적어도 화면이 멈추지 않게. 실제 합계는 글자로 읽는다. */
const MAX_CELLS = POINT_LIMIT + 10;

interface Cell {
  /** 왼쪽부터 칠하는 조각들 */
  bits: Bit[];
}

/**
 * 점수를 1점 한 칸으로 나눈다. 0.5점은 반 칸이고, 다음 분류가 남은 반 칸을 이어 채워 칸 수가 합계와 늘 맞는다.
 * 교환에서 늘어난 만큼은 분류마다 준 added로 긋고, 없으면 original 뒤에 온 만큼을 늘어난 것으로 본다.
 */
function toCells(parts: readonly PointPart[], from?: number): Cell[] {
  const original = parts.some((p) => p.added !== undefined) ? undefined : from;
  const cells: Cell[] = [];
  let room = 0;
  let at = 0;
  let last: Bit | undefined;
  const push = ({ category, color }: PointPart, points: number, kind: Kind) => {
    let left = points;
    while (left > 1e-9) {
      if (room <= 1e-9) {
        if (cells.length === MAX_CELLS) return;
        cells.push({ bits: [] });
        room = 1;
      }
      let w = Math.min(room, left);
      let k = kind;
      if (kind === "plain" && original !== undefined) {
        if (at >= original - 1e-9) k = "added";
        else w = Math.min(w, original - at);
      }
      const { bits } = cells[cells.length - 1]!;
      const seam = !last || last.category === category ? undefined : last.color === color ? "same" : bits.length > 0 ? "diff" : undefined;
      last = { category, color, w, kind: k, seam };
      bits.push(last);
      room -= w;
      left -= w;
      at += w;
    }
  };
  for (const p of parts) {
    const over = Math.min(p.over?.points ?? 0, p.points);
    // 한도를 넘긴 것은 대개 더 담은 것이라, 겹치면 빨간 빗금만 긋는다.
    const added = Math.min(Math.max(0, (p.added ?? 0) - over), p.points - over);
    push(p, p.points - over - added, "plain");
    push(p, added, "added");
    push(p, over, "over");
  }
  return cells;
}

/** 조각 앞의 금이 차지하는 폭(칸 폭의 비율). 한 칸을 나눠 쓴 다른 색 사이의 흰 금은, 칸이 좁은 한 줄 모양(line)에서는 긋지 않는다. */
const seamWidth = ({ seam }: Bit, line: boolean) => (seam === "same" ? 0.14 : seam === "diff" && !line ? 0.09 : 0);

function paint(bits: readonly Bit[], line: boolean): string {
  let at = 0;
  const stops: string[] = [];
  for (const b of bits) {
    const cut = seamWidth(b, line);
    if (cut) stops.push(`var(${b.seam === "same" ? "--forest" : "--surface"}) ${at * 100}% ${(at + cut) * 100}%`);
    stops.push(`${b.color} ${(at + cut) * 100}% ${(at + b.w) * 100}%`);
    at += b.w;
  }
  if (at < 1 - 1e-9) stops.push(`var(--fillh) ${at * 100}% 100%`);
  return `linear-gradient(90deg, ${stops.join(", ")})`;
}

const hatch = ({ color, kind }: Bit) =>
  kind === "over"
    ? // 초록이나 나무색 위에서도 빨강이 보이게 흰 줄을 곁들인다.
      `repeating-linear-gradient(135deg, var(--red) 0 3px, var(--surface) 3px 4.5px, ${color} 4.5px 8px)`
    : `repeating-linear-gradient(135deg, ${color} 0 3px, var(--surface) 3px 6px)`;

/** 빗금 조각만 칸 위에 겹쳐 그린다. 앞 분류와의 금은 덮지 않는다. */
function Hatched({ bits, line }: { bits: readonly Bit[]; line: boolean }) {
  let at = 0;
  return bits.map((b, i) => {
    const cut = seamWidth(b, line);
    const left = at + cut;
    at += b.w;
    if (b.kind === "plain") return null;
    return <span key={i} data-hatch={b.kind} className="absolute inset-y-0" style={{ left: `${left * 100}%`, width: `${(b.w - cut) * 100}%`, background: hatch(b) }} />;
  });
}

/** 한도를 넘은 칸: 빨간 빗금. 반 점이면 채운 만큼만 긋고 나머지는 빈칸 색으로 덮는다. */
function overPaint(bits: readonly Bit[]): string {
  const hatch = "repeating-linear-gradient(135deg, var(--red) 0 4px, var(--redh) 4px 8px)";
  const w = bits.reduce((a, b) => a + b.w, 0);
  return w > 1 - 1e-9 ? hatch : `linear-gradient(90deg, transparent ${w * 100}%, var(--fillh) ${w * 100}%), ${hatch}`;
}

/**
 * 점수 상자(4판): 30칸, 한 칸이 1점, 색은 분류. 한도를 넘은 칸은 빨간 빗금으로 이어 붙인다.
 * line이면 표 줄 안에 넣는 가는 한 줄 모양.
 * original은 교환 전 합계: 그보다 늘어난 만큼은 빗금, 모자라면 빠진 칸을 점선으로 남긴다.
 */
export function PointBox({
  parts,
  line = false,
  original,
  label = "점수",
  className,
}: {
  parts: readonly PointPart[];
  line?: boolean;
  original?: number;
  label?: string;
  className?: string;
}) {
  const cells = toCells(parts, original);
  const total = parts.reduce((a, p) => a + p.points, 0);
  const n = Math.max(POINT_LIMIT, cells.length);
  const lostTo = original === undefined ? 0 : Math.ceil(original - 1e-9);
  return (
    <div
      role="img"
      aria-label={[
        `${label} ${formatPoints(total)}점`,
        total > POINT_LIMIT ? `한도 ${POINT_LIMIT}점에서 ${formatPoints(total - POINT_LIMIT)}점 넘음` : `한도 ${POINT_LIMIT}점`,
        original !== undefined ? `원래 ${formatPoints(original)}점` : "",
      ]
        .filter(Boolean)
        .join(", ")}
      className={cn("grid", line ? "gap-0.5" : "grid-cols-10 gap-1", className)}
      style={line ? { gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` } : undefined}
    >
      {Array.from({ length: n }, (_, i) => {
        const c = cells[i];
        const over = i >= POINT_LIMIT;
        const lost = !c && i < lostTo;
        if (!line && !over) return <Cell key={i} bits={c?.bits} lost={lost} />;
        return (
          <i
            key={i}
            data-lost={lost || undefined}
            className={cn("relative overflow-hidden", line ? "h-1.5 rounded-[2px]" : cn(cellClass, fade, "duration-(--dur-base) starting:opacity-0"), lost && "border-[1.5px] border-dashed border-dis")}
            style={{ background: lost ? undefined : !c ? "var(--fillh)" : over ? overPaint(c.bits) : paint(c.bits, line) }}
          >
            {c && !over && <Hatched bits={c.bits} line={line} />}
          </i>
        );
      })}
    </div>
  );
}

const cellClass = "aspect-square rounded-[5px]";
const fade = "transition-opacity ease-out-quick motion-reduce:duration-0";

/** 큰 상자의 한 칸. 색은 빈칸 위에 겹쳐 두어, 차고 빠질 때 서서히 바뀐다(그림 바탕은 CSS로 이어 바꿀 수 없다). */
function Cell({ bits, lost }: { bits: readonly Bit[] | undefined; lost: boolean }) {
  const color = bits && paint(bits, false);
  // 빠지는 동안에도 색이 남아 있게 앞의 색을 기억한다.
  const last = useRef(color);
  useEffect(() => {
    if (color) last.current = color;
  }, [color]);
  return (
    <i data-lost={lost || undefined} className={cn("relative overflow-hidden", cellClass, lost ? "border-[1.5px] border-dashed border-dis" : "bg-fillh")}>
      <span className={cn("absolute inset-0", fade, bits ? "duration-(--dur-base)" : "opacity-0 duration-(--dur-fast)")} style={{ background: color ?? last.current }}>
        {bits && <Hatched bits={bits} line={false} />}
      </span>
    </i>
  );
}

/** 점수 상자 아래의 분류별 점수. */
export function PointLegend({ parts, className }: { parts: readonly PointPart[]; className?: string }) {
  if (parts.length === 0) return null;
  return (
    <ul className={cn("flex flex-wrap gap-x-3.5 gap-y-1.5 text-[12.5px] text-mut", className)}>
      {parts.map((p) => (
        <li key={p.category} className={cn("num inline-flex items-center gap-1.5", p.over && "font-bold text-red")}>
          <span aria-hidden className="size-2.5 rounded-[3px]" style={{ background: p.color }} />
          {p.category || "분류 없음"} {formatPoints(p.points)}점{p.over && ` · ${p.over.count}개 넘음`}
        </li>
      ))}
    </ul>
  );
}
