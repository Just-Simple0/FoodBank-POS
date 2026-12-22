import { useEffect, useLayoutEffect, type RefObject } from "react";
import { DUR, play, TINT } from "./motion";

/** 저장한 줄이 있는 표. */
export type SavedList = "customers" | "products";

// 저장은 판(CustomerEditor 등)이 하고 줄은 표가 그린다. 새 줄은 목록을 다시 받은 뒤에야 생기므로 잠깐 적어 두고 표가 찾아 쓴다.
const waiting = new Map<string, number>();
const tables = new Set<() => void>();
/** 이만큼 지나도 그 줄이 보이지 않으면(다른 쪽에 있음 등) 잊는다. 뒤늦게 물들면 무엇 때문인지 알 수 없다. */
const KEEP_MS = 6000;

/** 방금 저장한 것. 목록에 그 줄이 보이면 초록으로 한 번 물든다. */
export function markSaved(list: SavedList, ids: readonly number[]) {
  for (const id of ids) waiting.set(`${list}/${id}`, Date.now() + KEEP_MS);
  tables.forEach((look) => look());
}

/** 표가 부른다: 보이는 줄 가운데 방금 저장한 것을 물들인다. */
export function useSavedRows(list: SavedList | undefined, body: RefObject<HTMLElement | null>) {
  const look = () => {
    if (!list || waiting.size === 0) return;
    for (const [key, until] of waiting) {
      if (Date.now() > until) {
        waiting.delete(key);
        continue;
      }
      const [of, id] = key.split("/");
      const row = of === list && body.current?.querySelector<HTMLElement>(`tr[data-row="${id}"]`);
      // 좁은 창에서 판이 목록을 가리고 있으면 판을 닫을 때까지 기다린다.
      if (!row || !row.isConnected || row.getClientRects().length === 0) continue;
      waiting.delete(key);
      play(row, TINT, DUR.tint);
    }
  };
  useLayoutEffect(look);
  useEffect(() => {
    if (!list) return;
    tables.add(look);
    return () => void tables.delete(look);
    // look은 list와 body만 본다(body는 늘 같은 ref).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list]);
}
