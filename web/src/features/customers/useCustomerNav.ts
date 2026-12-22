import { useLocation, useNavigate } from "react-router";

interface OpenedFrom {
  /** 판을 연 목록의 찾는 조건. 닫을 때 그 목록으로 되돌아가면 되는지 본다. */
  from: string;
}

/**
 * 고객 탭 안에서 판·엑셀 올리기를 여닫는 길. 찾는 조건은 늘 주소에 두고 다닌다.
 * 목록에서 열면 방문 기록을 하나 쌓고(뒤로 가기로 닫힌다), 열린 채 다른 고객으로 바꾸면 쌓지 않는다.
 */
export function useCustomerNav() {
  const navigate = useNavigate();
  const { search, state } = useLocation();
  const opened = state as OpenedFrom | null;

  return {
    open(pathname: string, replace: boolean) {
      void navigate({ pathname, search }, replace ? { replace: true, state } : { state: { from: search } satisfies OpenedFrom });
    },
    /** 판을 닫되 찾는 조건을 모두 푼다(방금 추가한 고객이 보이게). 지원이 아닌 고객도 추가했으면 모든 상태를 연다. 책임자만 쓴다. */
    closeToAdded(anyStatus: boolean) {
      const to = anyStatus ? "?status=all" : "";
      if (opened && opened.from === to && search === to) void navigate(-1);
      else void navigate(`/customers${to}`, { replace: true });
    },
    close() {
      // 목록에서 열었고 그사이 조건이 그대로면 되돌아간다. 주소로 바로 들어왔거나 조건을 바꿨으면 지금 조건의 목록으로 바꾼다.
      if (opened && opened.from === search) void navigate(-1);
      else void navigate({ pathname: "/customers", search }, { replace: true });
    },
  };
}
