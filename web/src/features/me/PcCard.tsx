import { Button } from "../../components/Button";
import { Switch } from "../../components/Check";
import { toastSuccess } from "../../components/toast";
import { playAlertSound, useAlertSound } from "../../lib/alertSound";
import { Card } from "./Card";

/** 이 PC(ME-04): 브라우저에만 저장하고 누르는 즉시 바뀌는 설정. 설정 하나가 한 줄이다. */
export function PcCard() {
  const [on, setOn] = useAlertSound();
  return (
    <Card title="이 PC" description="이 PC에서만 바뀌어요. 다른 PC는 그대로예요.">
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Switch
            checked={on}
            onChange={(next) => {
              setOn(next);
              toastSuccess(next ? "이 PC에서 알림음을 켰어요." : "이 PC에서 알림음을 껐어요.");
            }}
          >
            막혔을 때 알림음
          </Switch>
          <Button size="sm" icon="vol" onClick={playAlertSound}>
            들어 보기
          </Button>
        </div>
        <p className="text-[12.5px] leading-normal text-mut">창구에서 잘못된 바코드 · 처음 보는 바코드 · 한도 넘음 · 이번 달 이미 받은 고객일 때 울려요.</p>
      </div>
    </Card>
  );
}
