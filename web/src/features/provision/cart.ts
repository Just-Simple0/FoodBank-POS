import { toTenths, fromTenths } from "../../lib/points";

/** 장바구니 한 줄. 교환에서 상품이 지워진 원래 품목은 productId 없이 originalItemId로 남는다. */
export interface CartLine {
  key: string;
  productId: number | null;
  originalItemId?: number;
  name: string;
  category: string;
  price: number;
  quantity: number;
  /** 이 줄에 담을 수 있는 가장 큰 수량. 교환에서 지워진 상품은 원래 수량까지만. */
  max?: number;
}

export interface Cart {
  lines: CartLine[];
  past: CartLine[][];
  future: CartLine[][];
}

export type CartAction =
  | { type: "add"; line: Omit<CartLine, "key" | "quantity">; quantity: number }
  | { type: "setQty"; key: string; quantity: number }
  | { type: "remove"; key: string }
  | { type: "clear" }
  | { type: "reset"; lines: CartLine[] }
  /** 담은 뒤 고쳐진 상품의 이름·분류·점수. 사람이 담고 뺀 일이 아니라 되돌리기 기록은 남기지 않는다. */
  | { type: "refresh"; products: readonly { id: number; name: string; category: string; price: number }[] }
  | { type: "undo" }
  | { type: "redo" };

export const MAX_QTY = 999;
const HISTORY = 50;

export const emptyCart = (lines: CartLine[] = []): Cart => ({ lines, past: [], future: [] });

export function lineKey(l: { productId: number | null; originalItemId?: number }): string {
  return l.productId !== null ? `p${l.productId}` : `o${l.originalItemId}`;
}

function commit(cart: Cart, lines: CartLine[]): Cart {
  if (lines === cart.lines) return cart;
  return { lines, past: [...cart.past, cart.lines].slice(-HISTORY), future: [] };
}

export const maxQty = (l: { max?: number }) => Math.min(MAX_QTY, l.max ?? MAX_QTY);
const clampQty = (q: number, l: { max?: number }) => Math.min(maxQty(l), Math.max(1, Math.floor(q)));

export function cartReducer(cart: Cart, a: CartAction): Cart {
  switch (a.type) {
    case "add": {
      const key = lineKey(a.line);
      const i = cart.lines.findIndex((l) => l.key === key);
      // 이미 있으면 수량만 늘린다(예전 앱과 같음).
      if (i >= 0) {
        const lines = cart.lines.slice();
        const { name, category, price } = a.line;
        // 상품은 방금 찾은 값으로 맞춘다. 그사이 점수가 고쳐졌으면 서버도 새 점수로 적는다.
        lines[i] = { ...lines[i]!, name, category, price, quantity: clampQty(lines[i]!.quantity + a.quantity, lines[i]!) };
        return commit(cart, lines);
      }
      return commit(cart, [...cart.lines, { ...a.line, key, quantity: clampQty(a.quantity, a.line) }]);
    }
    case "setQty": {
      const i = cart.lines.findIndex((l) => l.key === a.key);
      if (i < 0 || !Number.isFinite(a.quantity)) return cart;
      const q = clampQty(a.quantity, cart.lines[i]!);
      if (cart.lines[i]!.quantity === q) return cart;
      const lines = cart.lines.slice();
      lines[i] = { ...lines[i]!, quantity: q };
      return commit(cart, lines);
    }
    case "remove": {
      if (!cart.lines.some((l) => l.key === a.key)) return cart;
      return commit(
        cart,
        cart.lines.filter((l) => l.key !== a.key),
      );
    }
    case "clear":
      return cart.lines.length ? commit(cart, []) : cart;
    case "reset":
      return commit(cart, a.lines);
    case "refresh": {
      const now = new Map(a.products.map((p) => [p.id, p]));
      // 되돌려도 옛 점수가 살아나지 않게 기록 속의 줄도 함께 고친다.
      const fix = (lines: CartLine[]) =>
        lines.map((l) => {
          const p = l.productId === null ? undefined : now.get(l.productId);
          return p ? { ...l, name: p.name, category: p.category, price: p.price } : l;
        });
      return { lines: fix(cart.lines), past: cart.past.map(fix), future: cart.future.map(fix) };
    }
    case "undo": {
      const prev = cart.past.at(-1);
      if (!prev) return cart;
      return { lines: prev, past: cart.past.slice(0, -1), future: [cart.lines, ...cart.future] };
    }
    case "redo": {
      const next = cart.future[0];
      if (!next) return cart;
      return { lines: next, past: [...cart.past, cart.lines], future: cart.future.slice(1) };
    }
  }
}

export function cartTotal(lines: readonly CartLine[]): number {
  return fromTenths(lines.reduce((s, l) => s + toTenths(l.price) * l.quantity, 0));
}

export function cartCount(lines: readonly CartLine[]): number {
  return lines.reduce((s, l) => s + l.quantity, 0);
}
