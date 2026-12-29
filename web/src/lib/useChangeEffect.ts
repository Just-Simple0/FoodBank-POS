import { useEffect, useRef } from "react";

/**
 * useEffect와 같지만, 잠갔다가 돌아온 때는 다시 돌지 않는다(값이 정말 바뀌었거나 처음 그릴 때만).
 * 잠그면 화면의 효과가 모두 풀렸다가 돌아올 때 다시 걸린다(app/desk.ts). 칸을 비우거나 초점을 옮기는 효과가 그때 또 돌면
 * 적던 것이 지워지므로 그런 효과는 이것을 쓴다. 듣기(addEventListener)처럼 풀고 걸어야 하는 것은 useEffect로 둔다.
 */
export function useChangeEffect(run: () => void, deps: readonly unknown[]) {
  const seen = useRef<readonly unknown[] | null>(null);
  useEffect(() => {
    const was = seen.current;
    if (was && deps.length === was.length && deps.every((d, i) => Object.is(d, was[i]))) return;
    seen.current = deps;
    run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
