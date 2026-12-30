import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useMemo } from "react";

/**
 * 찾을 때마다 서버에서 새로 받게 한다. 받아 둔 목록은 잠깐(30초) 그대로 쓰는데, 그사이 다른 PC에서 등록한 것을 다시 찾으면 계속 없다고 나온다.
 * list는 목록의 이름(queryKey)이고, 그 마지막 자리에 찾는 말(q)이 든 조건이 온다.
 */
export function useSearchAgain(list: QueryKey) {
  const qc = useQueryClient();
  const name = JSON.stringify(list);
  return useMemo(() => {
    const queryKey = JSON.parse(name) as QueryKey;
    return {
      /** 다른 말로 찾기 바로 전에. 그 말로 전에 받아 둔 답을 버린다. 보이던 목록은 새로 올 때까지 그대로 있다. */
      forget: (q: string) =>
        void (q && qc.removeQueries({ queryKey, type: "inactive", predicate: (query) => (query.queryKey.at(-1) as { q?: string } | undefined)?.q === q })),
      /** 같은 말로 다시 찾기. 이미 받는 중이면 그것을 기다린다. */
      again: () => void qc.refetchQueries({ queryKey, type: "active" }, { cancelRefetch: false }),
    };
  }, [qc, name]);
}
