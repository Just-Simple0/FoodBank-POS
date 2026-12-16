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
        lines[i] = { ...lines[i]!, quantity: clampQty(lines[i]!.quantity + a.quantity, lines[i]!) };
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
