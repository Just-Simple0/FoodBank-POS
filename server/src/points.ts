/**
 * 점수 계산. 단가는 0.1점 단위(numeric(6,1))라 부동소수 오차가 없게 0.1점 정수로 더한다.
 */
export const POINT_LIMIT = 30;

export function toTenths(points: number | string): number {
  return Math.round(Number(points) * 10);
}

export function fromTenths(tenths: number): number {
  return tenths / 10;
}

export interface PolicyItem {
  category: string;
  /** 0.1점 정수 */
  priceTenths: number;
  quantity: number;
}

export interface CategoryPolicy {
  category: string;
  mode: "category" | "price";
  limit: number;
  active: boolean;
}

export type Violation =
  | { category: string; mode: "category"; limit: number; quantity: number }
  | { category: string; mode: "price"; limit: number; price: number; quantity: number };

/**
 * 분류별 수량 한도를 넘은 것. 넘어도 막지는 않고 확인을 받는다(예전 앱과 같음).
 * - 분류 모드: 그 분류 수량 합계가 한도를 넘으면.
 * - 가격 모드: 그 분류 안에서 같은 단가끼리 수량 합계가 한도를 넘으면.
 * 꺼진 정책, 정책이 없는 분류, 분류가 빈 상품은 보지 않는다.
 */
export function categoryViolations(items: readonly PolicyItem[], policies: readonly CategoryPolicy[]): Violation[] {
  const byCat = new Map<string, PolicyItem[]>();
  for (const it of items) {
    const cat = it.category.trim();
    if (!cat) continue;
    const list = byCat.get(cat) ?? [];
    list.push(it);
    byCat.set(cat, list);
  }
  const out: Violation[] = [];
  for (const p of policies) {
    if (!p.active) continue;
    const list = byCat.get(p.category.trim());
    if (!list) continue;
    if (p.mode === "category") {
      const q = list.reduce((s, it) => s + it.quantity, 0);
      if (q > p.limit) out.push({ category: p.category, mode: "category", limit: p.limit, quantity: q });
    } else {
      const byPrice = new Map<number, number>();
      for (const it of list) byPrice.set(it.priceTenths, (byPrice.get(it.priceTenths) ?? 0) + it.quantity);
      for (const [pt, q] of [...byPrice].sort((a, b) => a[0] - b[0])) {
        if (q > p.limit) out.push({ category: p.category, mode: "price", limit: p.limit, price: fromTenths(pt), quantity: q });
      }
    }
  }
  return out;
}

/** EAN-13 체크 숫자 검사 */
export function isEan13(code: string): boolean {
  if (!/^\d{13}$/.test(code)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(code[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10 === Number(code[12]);
}
