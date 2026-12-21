import { cn } from "../lib/cn";
import { categoryColor } from "../lib/category";
import { formatPoints, POINT_LIMIT } from "../lib/points";

export interface PointPart {
  category: string;
  points: number;
}

/** 같은 분류를 모으고 0점은 뺀다(처음 나온 차례대로). */
export function sumByCategory(lines: readonly { category: string; price: number; quantity: number }[]): PointPart[] {
  const m = new Map<string, number>();
  for (const l of lines) m.set(l.category, (m.get(l.category) ?? 0) + l.price * l.quantity);
  return [...m].filter(([, p]) => p > 0).map(([category, points]) => ({ category, points }));
}

/** 넘은 칸은 한 줄(10칸)까지만 그린다. 점수·수량을 크게 잘못 적어도 화면이 멈추지 않게. 실제 합계는 글자로 읽는다. */
const MAX_CELLS = POINT_LIMIT + 10;

interface Cell {
  /** 왼쪽부터 칠하는 조각들: [색, 폭(0~1)] */
  bits: [string, number][];
}

/** 점수를 1점 한 칸으로 나눈다. 0.5점은 반 칸이고, 다음 분류가 남은 반 칸을 이어 채워 칸 수가 합계와 늘 맞는다. */
function toCells(parts: readonly PointPart[]): Cell[] {
  const cells: Cell[] = [];
  let room = 0;
  for (const p of parts) {
    let left = p.points;
    const color = categoryColor(p.category);
    while (left > 1e-9) {
      if (room <= 1e-9) {
        if (cells.length === MAX_CELLS) return cells;
        cells.push({ bits: [] });
        room = 1;
      }
      const w = Math.min(room, left);
      cells[cells.length - 1]!.bits.push([color, w]);
      room -= w;
      left -= w;
    }
  }
  return cells;
}

function paint(bits: Cell["bits"]): string {
  let at = 0;
  const stops: string[] = [];
  for (const [c, w] of bits) {
    stops.push(`${c} ${at * 100}% ${(at + w) * 100}%`);
    at += w;
  }
  if (at < 1 - 1e-9) stops.push(`var(--fillh) ${at * 100}% 100%`);
  return `linear-gradient(90deg, ${stops.join(", ")})`;
}

/** 한도를 넘은 칸: 빨간 빗금. 반 점이면 채운 만큼만 긋고 나머지는 빈칸 색으로 덮는다. */
function overPaint(bits: Cell["bits"]): string {
  const hatch = "repeating-linear-gradient(135deg, var(--red) 0 4px, var(--redh) 4px 8px)";
  const w = bits.reduce((a, b) => a + b[1], 0);
  return w > 1 - 1e-9 ? hatch : `linear-gradient(90deg, transparent ${w * 100}%, var(--fillh) ${w * 100}%), ${hatch}`;
}

/**
 * 점수 상자(4판): 30칸, 한 칸이 1점, 색은 분류. 한도를 넘은 칸은 빨간 빗금으로 이어 붙인다.
 * line이면 표 줄 안에 넣는 가는 한 줄 모양. original은 교환 전 합계 자리 표시.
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
  const cells = toCells(parts);
  const total = parts.reduce((a, p) => a + p.points, 0);
  const n = Math.max(POINT_LIMIT, cells.length);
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
        return (
          <i
            key={i}
            className={cn(line ? "h-1.5 rounded-[2px]" : "aspect-square rounded-[5px]", original !== undefined && i === Math.ceil(original) - 1 && "shadow-[3px_0_0_var(--ink)]")}
            style={{ background: !c ? "var(--fillh)" : over ? overPaint(c.bits) : paint(c.bits) }}
          />
        );
      })}
    </div>
  );
}

/** 점수 상자 아래의 분류별 점수. */
export function PointLegend({ parts, className }: { parts: readonly PointPart[]; className?: string }) {
  if (parts.length === 0) return null;
  return (
    <ul className={cn("flex flex-wrap gap-x-3.5 gap-y-1.5 text-[12.5px] text-mut", className)}>
      {parts.map((p) => (
        <li key={p.category} className="num inline-flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-[3px]" style={{ background: categoryColor(p.category) }} />
          {p.category || "분류 없음"} {formatPoints(p.points)}점
        </li>
      ))}
    </ul>
  );
}
