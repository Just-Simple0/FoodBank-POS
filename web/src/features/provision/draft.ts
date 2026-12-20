import { PROVISION_NOTE_MAX } from "../../api/provision";
import { stripRrn } from "../../lib/rrn";
import type { CartLine } from "./cart";

/**
 * 대기 중인 고객과 담은 물건을 이 브라우저에 잠깐 남긴다(새로 고침, 실수로 닫음 대비).
 * 고객 이름·연락처는 남기지 않고 고객 번호와 상품 줄, 적던 이번 제공 비고만 남긴다. 같은 날, 같은 계정·기기에서만 되살린다.
 * 날짜가 지난 것은 열 때 지운다.
 */
interface DraftVisitor {
  customerId: number;
  lifelove: boolean;
  /** 이번 제공 비고. 이 칸이 없던 때의 임시 저장은 빈 글자로 읽는다. */
  note: string;
  lines: CartLine[];
}
export interface Draft {
  v: 1;
  active: number | null;
  visitors: DraftVisitor[];
}

const PREFIX = "pos.provision.draft:";

export function draftKey(userId: number, deviceId: number, day: string) {
  return `${PREFIX}${userId}:${deviceId}:${day}`;
}

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadDraft(key: string, day: string): Draft | null {
  const s = storage();
  if (!s) return null;
  // 오늘 것이 아닌 임시 저장은 지운다.
  for (let i = s.length - 1; i >= 0; i--) {
    const k = s.key(i);
    if (k?.startsWith(PREFIX) && !k.endsWith(`:${day}`)) s.removeItem(k);
  }
  try {
    const raw = s.getItem(key);
    if (!raw) return null;
    const d = JSON.parse(raw) as Draft;
    if (d?.v !== 1 || !Array.isArray(d.visitors)) return null;
    const visitors = d.visitors
      .filter((v) => Number.isInteger(v?.customerId) && Array.isArray(v.lines))
      .map((v) => ({
        customerId: v.customerId,
        lifelove: v.lifelove === true,
        note: typeof v.note === "string" ? stripRrn(v.note).slice(0, PROVISION_NOTE_MAX) : "",
        lines: v.lines.filter(
          (l) =>
            typeof l?.key === "string" &&
            typeof l.name === "string" &&
            typeof l.category === "string" &&
            Number.isFinite(l.price) &&
            Number.isInteger(l.quantity) &&
            l.quantity >= 1 &&
            (l.productId === null || Number.isInteger(l.productId)),
        ),
      }));
    return { v: 1, active: typeof d.active === "number" ? d.active : null, visitors };
  } catch {
    return null;
  }
}

export function saveDraft(key: string, draft: Draft) {
  const s = storage();
  if (!s) return;
  try {
    if (draft.visitors.length === 0) s.removeItem(key);
    // 비고에 주민번호 모양이 있으면 그 부분은 이 PC에 남기지 않는다(서버도 받지 않는다).
    else s.setItem(key, JSON.stringify({ ...draft, visitors: draft.visitors.map((v) => ({ ...v, note: stripRrn(v.note) })) }));
  } catch {
    // 저장 공간이 꽉 찼거나 막혀 있으면 임시 저장 없이 계속한다.
  }
}
