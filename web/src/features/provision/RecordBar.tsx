import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { Button } from "../../components/Button";
import { PanelBar } from "../../components/SidePanel";
import { warningTexts, type ServerWarnings } from "./limits";
import { cn } from "../../lib/cn";

export interface RecordBarHandle {
  focus: () => void;
}

/** 오른쪽 기둥의 가득 찬 단추: 글은 왼쪽, 키 꼬리표는 오른쪽 끝. */
export const wideButton = "w-full justify-start [&>:last-child:not(:first-child)]:ml-auto";

/** 기록 단추를 못 누르는 까닭. 단추 위에 둔다: 아래에 두면 까닭이 생기고 없어질 때마다 맨 아래의 단추가 오르내린다. */
export function Why({ children, late = false }: { children: string; /** 금방 끝나면 보이지 않게 조금 늦게 나타난다. */ late?: boolean }) {
  return <p className={cn("mx-0.5 mb-1.5 text-right text-[13px] text-mut", late && "[animation:overlay-in_160ms_400ms_both]")}>{children}</p>;
}

/**
 * 그 자리 확인 띠(PRV-04): 기록 단추 자리에서 분류 한도·생명사랑 겹침을 한 번에 묻는다. 막는 일이 아니라 묻는 일이라 창을 띄우지 않는다.
 * 커서는 「이대로 기록」에 있어 Enter로 기록, Esc로 돌아가서 고친다. 목록이 달라지면(changed) 까닭을 적고 다시 묻는다.
 */
export const RecordBar = forwardRef<
  RecordBarHandle,
  { warnings: ServerWarnings; customerName: string; changed: boolean; pending: boolean; onBack: () => void; onConfirm: () => void }
>(function RecordBar({ warnings, customerName, changed, pending, onBack, onConfirm }, ref) {
  const confirmRef = useRef<HTMLButtonElement>(null);
  useImperativeHandle(ref, () => ({ focus: () => confirmRef.current?.focus() }), []);
  useEffect(() => confirmRef.current?.focus(), [warnings]);

  const latest = useRef({ pending, onBack });
  useEffect(() => {
    latest.current = { pending, onBack };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || latest.current.pending) return;
      // 띠가 뜬 채 처음 보는 바코드를 찍어 등록 칸이 열렸으면, 적던 등록 칸이 먼저 닫힌다.
      if (document.querySelector("[data-new-product]")) return;
      e.preventDefault();
      latest.current.onBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <PanelBar title="이대로 기록할까요?" items={warningTexts(warnings, customerName)}>
      <div className="flex w-full flex-col gap-2">
        {changed && (
          <p role="alert" className="keep-lines text-[13.5px] font-semibold">
            {"확인하는 사이 분류 정책이 바뀌어 경고가 달라졌어요.\n바뀐 내용을 보고 다시 확인해 주세요."}
          </p>
        )}
        <Button className={wideButton} keys={["Esc"]} disabled={pending} onClick={onBack}>
          <span>돌아가서 고치기</span>
        </Button>
        <Button
          ref={confirmRef}
          variant="primary"
          className={wideButton}
          keys={["Enter"]}
          pending={pending}
          // 기록하려고 누른 Ctrl+Enter를 떼지 않고 있어도 띠가 저절로 넘어가지 않게.
          onKeyDown={(e) => e.key === "Enter" && (e.repeat || e.ctrlKey || e.metaKey) && e.preventDefault()}
          onClick={onConfirm}
        >
          <span>이대로 기록</span>
        </Button>
      </div>
    </PanelBar>
  );
});
