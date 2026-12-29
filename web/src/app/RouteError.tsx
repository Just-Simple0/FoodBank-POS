import { isRouteErrorResponse, useRouteError } from "react-router";
import { Button } from "../components/Button";
import { Tag } from "../components/Tag";
import { DoorActions, StateLayout } from "./StateScreen";

/** 화면 코드에서 예상 못 한 오류가 났을 때. 자세한 내용은 개발자 도구 콘솔에만 남긴다. */
export function RouteError() {
  const err = useRouteError();
  if (!isRouteErrorResponse(err)) console.error(err);
  return <CrashScreen />;
}

export function CrashScreen() {
  return (
    <StateLayout
      tag={<Tag tone="red">화면 오류</Tag>}
      title="화면을 그리다 문제가 생겼어요"
      text={["새로 고치면 대부분 해결돼요.\n계속되면 책임자에게 어떤 화면에서 무엇을 눌렀는지 알려 주세요."]}
    >
      <DoorActions>
        <Button autoFocus variant="primary" size="lg" keys={["F5"]} onClick={() => window.location.reload()}>
          새로 고침
        </Button>
      </DoorActions>
    </StateLayout>
  );
}
