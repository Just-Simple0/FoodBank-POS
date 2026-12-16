/** 서버(server/src/points.ts)와 같은 계산. 화면에서 바로 보여 주는 용도이고, 최종 판단은 서버가 한다. */
export const POINT_LIMIT = 30;

export const toTenths = (p: number) => Math.round(p * 10);
export const fromTenths = (t: number) => t / 10;

const pointFmt = new Intl.NumberFormat("ko-KR", { minimumFractionDigits: 0, maximumFractionDigits: 1 });
/** 12 → "12", 12.5 → "12.5" */
export function formatPoints(p: number): string {
  return pointFmt.format(p);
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

export function categoryViolations(
  items: readonly { category: string; price: number; quantity: number }[],
  policies: readonly CategoryPolicy[],
): Violation[] {
  const byCat = new Map<string, { priceTenths: number; quantity: number }[]>();
  for (const it of items) {
    const cat = it.category.trim();
    if (!cat) continue;
    const list = byCat.get(cat) ?? [];
    list.push({ priceTenths: toTenths(it.price), quantity: it.quantity });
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

export function violationText(v: Violation): string {
  return v.mode === "category"
    ? `${v.category} ${v.quantity}개 (한도 ${v.limit}개)`
    : `${v.category} ${formatPoints(v.price)}점짜리 ${v.quantity}개 (한도 ${v.limit}개)`;
}

export function isEan13(code: string): boolean {
  if (!/^\d{13}$/.test(code)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(code[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10 === Number(code[12]);
}
