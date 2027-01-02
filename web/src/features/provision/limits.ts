import { sumByCategory, type PointPart } from "../../components/PointBox";
import { categoryColor, categorySlots } from "../../lib/category";
import { josa } from "../../lib/josa";
import { formatPoints, fromTenths, POINT_LIMIT, toTenths, type CategoryPolicy, type Violation } from "../../lib/points";
import type { CartLine } from "./cart";

interface Line {
  category: string;
  price: number;
  quantity: number;
}

/** 이미 끝난 기록은 담은 차례 그대로 자리를 준다. */
const slotsOf = (lines: readonly Line[]) => categorySlots([], lines.map((l) => l.category));

/** 서버가 확인을 요청한 내용. */
export interface ServerWarnings {
  violations: Violation[];
  lifeloveRepeat: { quarter: string } | null;
}

export interface LimitChip {
  key: string;
  category: string;
  color: string;
  /** 점수별로 세는 분류에서 어느 점수를 센 것인지. */
  price?: number;
  count: number;
  limit: number;
}

/** 담은 분류의 한도만 '담은 수 / 한도'로. 점수별로 세는 분류는 담은 점수마다 하나씩. slots는 분류마다 색을 쓸 자리. */
export function limitChips(lines: readonly Line[], policies: readonly CategoryPolicy[], slots = slotsOf(lines)): LimitChip[] {
  return policies
    .filter((p) => p.active)
    .flatMap((p): LimitChip[] => {
      const category = p.category.trim();
      const mine = lines.filter((l) => l.category.trim() === category);
      if (mine.length === 0) return [];
      const chip = { key: category, category, color: categoryColor(category, slots), limit: p.limit };
      if (p.mode === "category") return [{ ...chip, count: mine.reduce((n, l) => n + l.quantity, 0) }];
      const byPrice = new Map<number, number>();
      for (const l of mine) byPrice.set(toTenths(l.price), (byPrice.get(toTenths(l.price)) ?? 0) + l.quantity);
      return [...byPrice]
        .sort(([a], [b]) => a - b)
        .map(([t, count]) => ({ ...chip, key: `${category}:${t}`, price: fromTenths(t), count }));
    });
}

const covers = (v: Violation, l: Line) => v.category.trim() === l.category.trim() && (v.mode === "category" || toTenths(v.price) === toTenths(l.price));

/** 한도를 넘긴 분류(점수별이면 그 점수)의 줄인지. */
export const isOverLine = (l: Line, violations: readonly Violation[]) => violations.some((v) => covers(v, l));

/** 원래보다 늘어난 점수만큼(차액), 더 담은 물품의 분류에 나눠 붙인다. 나중에 담은 것부터 센다. */
function addedByCategory(lines: readonly CartLine[], original: readonly CartLine[]): Map<string, number> {
  const sum = (ls: readonly CartLine[]) => ls.reduce((n, l) => n + toTenths(l.price) * l.quantity, 0);
  let left = Math.max(0, sum(lines) - sum(original));
  const out = new Map<string, number>();
  for (const l of [...lines].reverse()) {
    const more = Math.max(0, l.quantity - (original.find((o) => o.key === l.key)?.quantity ?? 0)) * toTenths(l.price);
    const take = Math.min(left, more);
    left -= take;
    out.set(l.category.trim(), (out.get(l.category.trim()) ?? 0) + take);
  }
  return out;
}

/** 교환의 점수 상자: 분류별 점수에, 늘어난 만큼 더 담은 점수(added)를 붙인다. */
export function exchangeParts(lines: readonly CartLine[], violations: readonly Violation[], original: readonly CartLine[], slots: readonly string[]): PointPart[] {
  const added = addedByCategory(lines, original);
  return pointParts(lines, violations, slots).map((p) => ({ ...p, added: fromTenths(added.get(p.category) ?? 0) }));
}

/** 점수 상자에 그릴 분류별 점수. 한도를 넘긴 분류에는 넘긴 물품(담은 차례로 한도 뒤에 온 것)의 점수와 개수를 붙인다. slots는 분류마다 색을 쓸 자리. */
export function pointParts(lines: readonly Line[], violations: readonly Violation[], slots: readonly string[] = slotsOf(lines)): PointPart[] {
  const over = new Map<string, { points: number; count: number }>();
  for (const v of violations) {
    let seen = 0;
    let tenths = 0;
    for (const l of lines) {
      if (!covers(v, l)) continue;
      const extra = Math.min(l.quantity, Math.max(0, seen + l.quantity - v.limit));
      tenths += extra * toTenths(l.price);
      seen += l.quantity;
    }
    const category = v.category.trim();
    const had = over.get(category);
    over.set(category, { points: (had?.points ?? 0) + fromTenths(tenths), count: (had?.count ?? 0) + v.quantity - v.limit });
  }
  return sumByCategory(lines.map((l) => ({ ...l, category: l.category.trim() })), slots).map((p) => {
    const o = over.get(p.category);
    return o ? { ...p, over: o } : p;
  });
}

/** '2026-Q4' → '2026년 4분기' */
function quarterText(q: string): string {
  const m = /^(\d{4})-Q([1-4])$/.exec(q);
  return m ? `${m[1]}년 ${m[2]}분기` : q;
}

/** 30점이 안 되면 얼마나 더 담을 수 있는지(#99). 다 찼으면 null. */
export function roomText(total: number): string | null {
  const left = toTenths(POINT_LIMIT) - toTenths(total);
  return left > 0 ? `합계가 ${formatPoints(total)}점이에요. ${formatPoints(fromTenths(left))}점 더 담을 수 있어요.` : null;
}

/** 확인 띠에 적을 문장들: 무엇이 얼마나 넘었는지. */
export function warningTexts(w: ServerWarnings, customerName: string): string[] {
  const out = w.violations.map((v) => {
    const what = v.mode === "category" ? josa(v.category, "이/가") : `${v.category} ${formatPoints(v.price)}점짜리가`;
    return `${what} 한도보다 ${v.quantity - v.limit}개 많아요(${v.quantity}개 · 한도 ${v.limit}개).`;
  });
  if (w.lifeloveRepeat) out.push(`${customerName}님은 이번 분기(${quarterText(w.lifeloveRepeat.quarter)})에 이미 생명사랑을 받았어요.`);
  return out;
}
