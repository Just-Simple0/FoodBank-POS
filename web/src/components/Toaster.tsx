import { Toaster as Sonner } from "sonner";
import { rem, useTextScale } from "../lib/textSize";
import { Icon } from "./Icon";
import { MAX_TOASTS, useToastRound } from "./toast";

/**
 * 짧은 알림 자리: 화면 위쪽 가운데(창구는 서서 쓰는 자리라 아래쪽은 잘 안 보인다는 현장 의견).
 * 옆 줄이 있는 화면에서는 본문 가운데에 오도록 AppShell이 --toast-shift를 정한다.
 * 잘 됐다는 알림은 숲색, 오류는 빨강. 오류만 닫기 단추가 있다.
 */
export function Toaster() {
  const scale = useTextScale();
  const round = useToastRound();
  return (
    <Sonner
      key={round}
      position="top-center"
      visibleToasts={MAX_TOASTS}
      expand
      gap={10 * scale}
      offset={{ top: `calc(${rem(14)} + var(--pan, 0px))` }}
      containerAriaLabel="알림"
      // 자리는 폭 없는 가운데 선 하나로 두고, 알림마다 제 폭의 절반만큼 왼쪽으로 옮긴다(길이가 달라도 저마다 가운데).
      // 잠김 예고(app/PinIdleLock.tsx)가 떠 있는 동안에는 그 아래로 비켜 준다.
      style={{ left: "calc(50% + var(--toast-shift, 0px))", right: "auto", width: 0, translate: "0 var(--lock-note, 0px)", transition: "translate var(--dur-move) var(--ease-move)" }}
      icons={{
        success: <Icon name="check" />,
        info: <Icon name="info" />,
        error: <Icon name="alert" />,
        close: <Icon name="x" />,
      }}
      toastOptions={{
        unstyled: true,
        closeButtonAriaLabel: "닫기",
        classNames: {
          toast:
            // 들어오고 자리를 옮기는 시간은 라이브러리 기본(400ms ease). 나갈 때는 지우기까지 200ms라 그 안에 끝낸다.
            "data-[removed=true]:duration-200! left-0! flex w-max! -translate-x-1/2 max-w-[min(92vw,40rem)] items-center gap-2.5 rounded-toast bg-forest py-[11px] pr-[18px] pl-4 text-[15px] font-semibold text-on shadow-toast",
          icon: "flex shrink-0 items-center",
          title: "keep-lines",
          description: "text-on-soft",
          error: "!bg-red !pr-3",
          // 되돌리기: 진한 바탕 위의 글자 단추.
          actionButton: "order-last -my-1.5 touch:-my-2.5 -mr-2 ml-1 h-8.5 touch:h-11 shrink-0 rounded-ctl-sm bg-on/15 px-3 text-[13.5px] font-bold text-on hover:bg-on/25",
          closeButton:
            "!static order-last ml-1 inline-flex !size-7 touch:!size-11 touch:!-my-2.5 shrink-0 items-center justify-center rounded-ctl-sm !border-0 !bg-transparent !text-on hover:!bg-on/15 !transform-none",
        },
      }}
    />
  );
}
