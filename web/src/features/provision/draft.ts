import { normalizeNote, PROVISION_NOTE_MAX } from "../../api/provision";
import { hasRrn, stripRrn } from "../../lib/rrn";
import type { ProductInfo } from "./counterSync";

/**
 * 예전 화면은 대기 고객과 담은 물건을 이 브라우저에 임시로 남겼다. 지금은 서버에 있어 모든 PC가 함께 본다.
 * 업데이트한 날 이 브라우저에 남아 있던 것을 처음 열 때 한 번 서버로 옮기고 지운다. 새로 적는 것은 없다.
 */
export interface OldVisitor {
  customerId: number;
  lifelove: boolean;
  note: string;
  lines: { product: ProductInfo; quantity: number }[];
  /** 옮길 때 쓸 변경 번호: 넣기, 비고, 줄마다 하나. 옮기다 창을 닫아도 다시 옮길 때 두 번 담기지 않게 적어 둔다. */
  ids: string[];
}
interface OldDraft {
  key: string;
  /** 담던 고객. */
  active: number | null;
  visitors: OldVisitor[];
}

const PREFIX = "pos.provision.draft:";

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** 제공할 때와 같은 모양으로 보고, 주민번호 모양이 있으면 그 부분을 뺀다(서버도 받지 않는다). */
function noteOf(note: unknown): string {
  const sent = normalizeNote(typeof note === "string" ? note.slice(0, PROVISION_NOTE_MAX) : "");
  return hasRrn(sent) ? stripRrn(sent) : sent;
}

function parse(raw: string | null): Omit<OldDraft, "key"> | null {
  try {
    const d = JSON.parse(raw ?? "") as { v?: number; active?: unknown; visitors?: Record<string, unknown>[] };
    if (d?.v !== 1 || !Array.isArray(d.visitors)) return null;
    const visitors = d.visitors.flatMap((v): OldVisitor[] => {
      if (!Number.isInteger(v?.customerId) || !Array.isArray(v.lines)) return [];
      const lines = (v.lines as Record<string, unknown>[]).flatMap((l) =>
        // 지워진 상품은 다시 담을 수 없다.
        Number.isInteger(l?.productId) && Number.isInteger(l.quantity) && Number(l.quantity) >= 1
          ? [{ product: { id: Number(l.productId), name: String(l.name ?? ""), category: String(l.category ?? ""), price: Number(l.price) || 0 }, quantity: Number(l.quantity) }]
          : [],
      );
      const had = Array.isArray(v.ids) && v.ids.length === lines.length + 2 ? (v.ids as string[]) : null;
      return [{ customerId: Number(v.customerId), lifelove: v.lifelove === true, note: noteOf(v.note), lines, ids: had ?? Array.from({ length: lines.length + 2 }, () => crypto.randomUUID()) }];
    });
    return { active: typeof d.active === "number" ? d.active : null, visitors };
  } catch {
    return null;
  }
}

/** 이 직원이 오늘 남겨 둔 것(어느 기기 번호로 남겼든). 지난 날의 것은 지운다. 돌려주기 전에 변경 번호를 붙여 다시 적어 둔다. */
export function oldDrafts(userId: number, day: string): OldDraft[] {
  const s = storage();
  if (!s) return [];
  const out: OldDraft[] = [];
  for (const key of Array.from({ length: s.length }, (_, i) => s.key(i)!).filter((k) => k.startsWith(PREFIX))) {
    if (!key.endsWith(`:${day}`)) s.removeItem(key);
    else if (key.startsWith(`${PREFIX}${userId}:`)) {
      const d = parse(s.getItem(key));
      if (!d?.visitors.length) {
        s.removeItem(key);
        continue;
      }
      try {
        s.setItem(key, JSON.stringify({ v: 1, active: d.active, visitors: d.visitors.map((v) => ({ ...v, lines: v.lines.map((l) => ({ ...l.product, productId: l.product.id, quantity: l.quantity })) })) }));
      } catch {
        // 적어 두지 못하면 옮기다 닫았을 때 두 번 담길 수 있어 옮기지 않는다.
        continue;
      }
      out.push({ key, ...d });
    }
  }
  return out;
}

export function forgetDraft(key: string) {
  storage()?.removeItem(key);
}

/** 이 브라우저의 임시 저장을 모두 지운다(중지되거나 등록이 풀린 PC). */
export function clearDrafts() {
  const s = storage();
  if (!s) return;
  for (let i = s.length - 1; i >= 0; i--) {
    const k = s.key(i);
    if (k?.startsWith(PREFIX)) s.removeItem(k);
  }
}
