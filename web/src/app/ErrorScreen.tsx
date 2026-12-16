import { ApiError, NETWORK_ERROR } from "../api/client";
import { Button } from "../components/Button";
import { Tag } from "../components/Tag";
import { StateLayout } from "./StateScreen";

/** 신원을 확인하지 못했거나 서버에 닿지 못했을 때. 서버가 준 안내를 그대로 보여 준다. */
export function ErrorScreen({ error, onRetry, retrying }: { error: unknown; onRetry: () => void; retrying: boolean }) {
  const api = error instanceof ApiError ? error : null;
  const network = api?.code === NETWORK_ERROR;
  const server = !api || api.status >= 500;

  const title = network
    ? "서버에 연결하지 못했어요"
    : server
      ? "서버에서 문제가 생겼어요"
      : "이 기기로는 접속할 수 없어요";

  return (
    <StateLayout tag={<Tag tone="danger">접속 안 됨</Tag>} title={title}>
      <p>{api?.message ?? "화면을 불러오지 못했어요."}</p>
      {server && !network && <p>잠시 뒤 다시 시도하세요. 계속되면 관리직에게 알려 주세요.</p>}
      <Button className="mt-2" onClick={onRetry} pending={retrying}>
        다시 시도
      </Button>
    </StateLayout>
  );
}
