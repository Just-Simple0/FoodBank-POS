import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { api } from "../../api/client";
import { meKey, type Me } from "../../api/me";
import { useMeClient } from "../../app/activeMe";

/** 한 버전의 바뀐 점. managers(책임자에게만)는 책임자에게만 온다. 글은 모두 글자로만 그린다. */
export interface ChangeNote {
  version: string;
  everyone: string[];
  managers?: string[];
}
export interface Changes {
  /** 지금 버전. */
  current: string;
  /** 새 버전부터. isNew: 이 직원이 아직 보지 않았다. */
  versions: (ChangeNote & { isNew: boolean })[];
}

const changesKey = ["me", "changes"] as const;

/** 바뀐 점은 볼 때만 받는다. 아직 안 본 것이 있는지는 내 상태(me.news)가 알려 준다. */
export function useChanges() {
  const qc = useQueryClient();
  const meClient = useMeClient();
  const load = useCallback(() => qc.fetchQuery({ queryKey: changesKey, queryFn: () => api.get<Changes>("/api/me/changes"), staleTime: 0, retry: false }), [qc]);
  /** 다 봤다고 적는다. 실패하면 다음에 내 상태를 받을 때 다시 안 본 것으로 돌아올 뿐이라 알리지 않는다. */
  const markSeen = useCallback(
    async (version: string) => {
      const quiet = () => meClient.setQueryData<Me>(meKey, (m) => m && { ...m, news: false });
      quiet();
      try {
        await api.post("/api/me/changes/seen", { version });
        // 그사이 앞서 물어 둔 내 상태가 늦게 왔을 수 있다.
        quiet();
      } catch {
        // 위에 적은 대로.
      }
    },
    [meClient],
  );
  return { load, markSeen };
}
