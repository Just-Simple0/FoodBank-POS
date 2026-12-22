import { useLocation, useNavigate } from "react-router";

interface OpenedFrom {
  /** 판을 연 목록의 주소 조건. 닫을 때 그 목록으로 되돌아가면 되는지 본다. */
  from: string;
}

/**
 * 관리 탭에서 판을 여닫는 길(고객 탭과 같은 방식). 목록에서 열면 방문 기록을 하나 쌓고(뒤로 가기로 닫힌다),
 * 열린 채 다른 줄로 바꾸면 쌓지 않는다. base는 닫으면 돌아갈 목록 주소.
 */
export function useAdminNav(base: string) {
  const navigate = useNavigate();
  const { search, state } = useLocation();
  const opened = state as OpenedFrom | null;
  return {
    open(pathname: string, replace: boolean) {
      void navigate({ pathname, search }, replace ? { replace: true, state } : { state: { from: search } satisfies OpenedFrom });
    },
    /** 판을 닫으면서 목록의 조건을 바꾼다(다른 상태의 목록에는 연 요청이 없다). */
    leave(to: string) {
      void navigate({ pathname: base, search: to }, { replace: true });
    },
    close() {
      if (opened && opened.from === search) void navigate(-1);
      else void navigate({ pathname: base, search }, { replace: true });
    },
  };
}
