import type { ReactNode } from "react";
import { Button } from "../../components/Button";
import { Switch } from "../../components/Check";
import { Segmented } from "../../components/Segmented";
import { toastSuccess } from "../../components/toast";
import { playAlertSound, useAlertSound } from "../../lib/alertSound";
import { useTextSize, type TextSize } from "../../lib/textSize";
import { Card } from "./Card";

const optionLabel = (text: string) => <span className="min-w-[44px] text-center">{text}</span>;
const TEXT_SIZES: { value: TextSize; label: ReactNode }[] = [
  { value: "normal", label: optionLabel("보통") },
  { value: "large", label: optionLabel("크게") },
];

/** 이 PC(ME-04): 브라우저에만 저장하고 누르는 즉시 바뀌는 설정. 설정 하나가 한 줄이다. */
export function PcCard() {
  const [on, setOn] = useAlertSound();
  const [size, setSize] = useTextSize();
  return (
    <Card title="이 PC" description="이 PC에서만 바뀌어요. 다른 PC는 그대로예요.">
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Switch
            checked={on}
            onChange={(next) => {
              setOn(next);
              // 잇달아 바꿔도 지금 것 하나만 보인다.
              toastSuccess(next ? "이 PC에서 알림음을 켰어요." : "이 PC에서 알림음을 껐어요.", "alert-sound");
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
      <div className="mt-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-line pt-3">
        <p className="text-[15px] font-semibold">
          {/* 이름은 고르기 묶음이 읽어 주므로 두 번 읽히지 않게. */}
          <span aria-hidden>글자 크기</span> <small className="ml-1 text-[13px] font-medium text-mut">크게는 모든 화면을 12.5% 키워요</small>
        </p>
        <Segmented
          label="글자 크기"
          hideLabel
          value={size}
          options={TEXT_SIZES}
          onChange={(next) => {
            setSize(next);
            toastSuccess(next === "large" ? "이 PC에서 글자를 크게 했어요." : "이 PC에서 글자를 보통으로 했어요.", "text-size");
          }}
        />
      </div>
    </Card>
  );
}
