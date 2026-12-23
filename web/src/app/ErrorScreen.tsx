import { ApiError, NETWORK_ERROR } from "../api/client";
import { Tag } from "../components/Tag";
import { RetryButton, StateLayout } from "./StateScreen";

/** 서버 오류에는 "잠시 뒤 다시…"를 화면이 따로 붙이므로, 서버 문구 끝의 같은 말은 뺀다. */
const withoutRetryHint = (message: string) => message.replace(/\s*잠시 뒤 다시 [^.]*\.$/, "") || "요청을 처리하지 못했어요.";

/**
 * 신원을 확인하지 못했거나 서버에 닿지 못했을 때. 서버가 준 안내를 그대로 보여 준다.
 * 누구인지 모르므로 왼쪽 띠에 계정·기기를 적지 않는다.
 */
export function ErrorScreen({ error, onRetry, retrying }: { error: unknown; onRetry: () => Promise<unknown>; retrying: boolean }) {
  const api = error instanceof ApiError ? error : null;
  const network = api?.code === NETWORK_ERROR;
  const server = !api || api.status >= 500;

  const title = network
    ? "서버에 연결하지 못했어요"
    : server
      ? "서버에서 문제가 생겼어요"
      : "이 기기로는 접속할 수 없어요";
  const text = network
    ? ["서버에 연결하지 못했어요.\n메인 PC와 Tailscale이 켜져 있는지 확인하세요."]
    : server
      ? [api ? withoutRetryHint(api.message) : "화면을 불러오지 못했어요.", "잠시 뒤 다시 시도하세요. 계속되면 책임자에게 알려 주세요."]
      : [api.message];

  return (
    <StateLayout tag={<Tag tone="red">접속 안 됨</Tag>} title={title} text={text}>
      <RetryButton key={title} onClick={onRetry} pending={retrying} still="방금 다시 해 봤지만 아직 접속되지 않아요.">
        다시 시도
      </RetryButton>
    </StateLayout>
  );
}
