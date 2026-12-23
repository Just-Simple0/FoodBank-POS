import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { DUR, glow } from "./motion";

/** 저장한 줄이 있는 표. */
export type SavedList = "customers" | "products" | "provisions" | "users";

// 저장은 판(CustomerEditor 등)이 하고 줄은 표가 그린다. 새 줄은 목록을 다시 받은 뒤에야 생기므로 잠깐 적어 두고 표가 찾아 쓴다.
const waiting = new Map<string, { from: number; until: number; columns: readonly string[] }>();
const tables = new Set<() => void>();
/** 이만큼 지나도 그 줄이 보이지 않으면(다른 쪽에 있음 등) 잊는다. 뒤늦게 물들면 무엇 때문인지 알 수 없다. */
const KEEP_MS = 6000;
/** 저장하면 목록을 다시 받는데, 그 시작이 표에 전해지기까지 조금 걸린다. 그 전에 물들이면 바뀌기 전 값을 강조한다. */
const SETTLE_MS = 50;

/**
 * 방금 저장한 것. 판이 닫혀 목록에 그 줄이 보이면 초록으로 한 번 물든다. 고친 칸(columns, 표의 열 id)은 더 진하게.
 * 판이 바로 닫히지 않는 곳(직원 추가 뒤의 그 사람의 판)은 닫힐 때 부른다.
 */
export function markSaved(list: SavedList, ids: readonly number[], columns: readonly string[] = []) {
  const from = Date.now() + SETTLE_MS;
  for (const id of ids) waiting.set(`${list}/${id}`, { from, until: Date.now() + KEEP_MS, columns });
  // 시계와 타이머가 1ms쯤 어긋날 수 있어 조금 더 기다린다. 이르게 보면 다시 볼 기회가 없다.
  setTimeout(() => tables.forEach((look) => look()), SETTLE_MS + 10);
}

/**
 * 보일 목록이 없는 동안(missing: 못 받아 오류 카드가 보이거나, 거기서 다시 받는 중) 저장한 줄을 잊지 않게 한다.
 * 목록이 오면 거기서부터 다시 센다. 다시 받기 시작한 때부터 세면 느린 답을 기다리다 잊는다.
 */
export function useKeepSaved(list: SavedList, missing: boolean) {
  useEffect(() => {
    if (!missing) return;
    const mine = () => [...waiting].filter(([key, w]) => key.startsWith(`${list}/`) && Date.now() <= w.until).map(([, w]) => w);
    const keep = () => mine().forEach((w) => (w.until = Infinity));
    keep();
    tables.add(keep);
    return () => {
      tables.delete(keep);
      for (const w of mine()) if (w.until === Infinity) w.until = Date.now() + KEEP_MS;
    };
  }, [list, missing]);
}

/** 시험이 다음 시험에 저장한 줄을 남기지 않게. */
export const resetSavedRowsForTest = () => waiting.clear();

/** 표가 부른다: 보이는 줄 가운데 방금 저장한 것을 물들인다. 다시 받는 중(refreshing)이거나, 못 받아 앞 값이 남았거나 아직 뼈대뿐이면(stale) 새 값이 온 뒤에. */
export function useSavedRows(list: SavedList | undefined, body: RefObject<HTMLElement | null>, refreshing: boolean, stale: boolean) {
  const busy = useRef(refreshing);
  const old = useRef(stale);
  const look = () => {
    if (!list || waiting.size === 0) return;
    for (const [key, w] of waiting) {
      const { from, until, columns } = w;
      const [of, id] = key.split("/");
      if (Date.now() > until) {
        waiting.delete(key);
        continue;
      }
      // 못 받은 동안은 잊지 않는다. 다시 받으면 그때부터 센다.
      if (of === list && old.current) {
        w.until = Infinity;
        continue;
      }
      if (busy.current || Date.now() < from) continue;
      if (of === list && until === Infinity) w.until = Date.now() + KEEP_MS;
      const row = of === list && body.current?.querySelector<HTMLElement>(`tr[data-row="${id}"]`);
      // 좁은 창에서 판이 목록을 가리고 있으면 판을 닫을 때까지 기다린다.
      if (!row || !row.isConnected || row.getClientRects().length === 0) continue;
      // 판이 열려 있는 줄은 고른 줄의 진한 바탕이고 눈도 판에 있다. 닫힐 때 시작해야 보인다.
      if (row.getAttribute("aria-selected") === "true") continue;
      waiting.delete(key);
      glow(row, "var(--saved)", DUR.saved);
      for (const td of row.children) if (columns.includes((td as HTMLElement).dataset.col ?? "")) glow(td, "var(--saved2)", DUR.saved, true);
    }
  };
  useLayoutEffect(() => {
    busy.current = refreshing;
    old.current = stale;
    look();
  });
  useEffect(() => {
    if (!list) return;
    tables.add(look);
    return () => {
      tables.delete(look);
      // 못 받은 채 표를 떠났으면 언제까지나 기다리지는 않는다.
      for (const [key, w] of waiting) if (key.startsWith(`${list}/`) && w.until === Infinity) w.until = Date.now() + KEEP_MS;
    };
    // look은 list와 ref만 본다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list]);
}
