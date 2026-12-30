import { forwardRef, useEffect, useImperativeHandle, useRef, type ReactNode } from "react";
import { Button } from "../../components/Button";
import { PanelBar } from "../../components/SidePanel";
import { formatPoints } from "../../lib/points";
import { warningTexts, type ServerWarnings } from "./limits";
import { digitJustTyped } from "./useCartShortcuts";
import { cn } from "../../lib/cn";
import { useChangeEffect } from "../../lib/useChangeEffect";

export interface RecordBarHandle {
  focus: () => void;
}

/** 오른쪽 기둥의 가득 찬 단추: 글은 왼쪽, 키 꼬리표는 오른쪽 끝. */
export const wideButton = "w-full justify-start [&>:last-child:not(:first-child)]:ml-auto";

/** 기록 단추를 못 누르는 까닭. 단추 위에 둔다: 아래에 두면 까닭이 생기고 없어질 때마다 맨 아래의 단추가 오르내린다. */
export function Why({ children, late = false }: { children: string; /** 금방 끝나면 보이지 않게 조금 늦게 나타난다. */ late?: boolean }) {
  return <p className={cn("mx-0.5 mb-1.5 text-right text-[13px] text-mut", late && "[animation:overlay-in_160ms_400ms_both]")}>{children}</p>;
}

/** 윈도우와 브라우저는 0.5초 안의 둘째 누르기를 두 번 누른 것(더블클릭)으로 본다. 그보다 조금 길게. */
const DOUBLE_MS = 600;

/**
 * 기록 단추 자리에서 묻는 띠(PRV-04). 막는 일이 아니라 묻는 일이라 창을 띄우지 않는다.
 * 커서는 기록 단추에 있어 Enter로 기록, Esc로 돌아가서 고친다. asked가 바뀌면 다시 묻는 것이라 커서를 도로 데려온다.
 * 바코드가 찍히는 중에 떴으면(서버가 물은 때) 커서를 데려오지 않는다. 뒤따라온 Enter가 기록을 누르지 않고, 찍은 상품은 그대로 담긴다.
 */
const AskBar = forwardRef<
  RecordBarHandle,
  { title: string; items: readonly string[]; asked: unknown; confirmLabel: string; pending: boolean; onBack: () => void; onConfirm: () => void; children?: ReactNode }
>(function AskBar({ title, items, asked, confirmLabel, pending, onBack, onConfirm, children }, ref) {
  const confirmRef = useRef<HTMLButtonElement>(null);
  useImperativeHandle(ref, () => ({ focus: () => confirmRef.current?.focus() }), []);
  const askedAt = useRef(-Infinity);
  useChangeEffect(() => {
    askedAt.current = performance.now();
    if (!digitJustTyped()) confirmRef.current?.focus();
  }, [asked]);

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
    <PanelBar title={title} items={items}>
      <div className="flex w-full flex-col gap-2">
        {children}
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
          // 「제공 기록」을 두 번 누르면(더블클릭) 둘째 누르기가 그 자리에 뜬 이 단추에 닿는다. 읽기 전에 넘어가지 않게 버린다.
          onClick={(e) => (e.detail > 1 && performance.now() - askedAt.current < DOUBLE_MS ? undefined : onConfirm())}
        >
          <span>{confirmLabel}</span>
        </Button>
      </div>
    </PanelBar>
  );
});

/** 분류 한도·생명사랑 겹침과 덜 담은 점수(room, 창구에서만)를 한 번에 묻는다. 목록이 달라지면(changed) 까닭을 적고 다시 묻는다. */
export const RecordBar = forwardRef<
  RecordBarHandle,
  { warnings: ServerWarnings; room?: string | null; customerName: string; changed: boolean; pending: boolean; onBack: () => void; onConfirm: () => void }
>(function RecordBar({ warnings, room, customerName, changed, ...rest }, ref) {
  const items = warningTexts(warnings, customerName);
  if (room) items.push(room);
  return (
    <AskBar ref={ref} title="이대로 기록할까요?" items={items} asked={warnings} confirmLabel="이대로 기록" {...rest}>
      {changed && (
        <p role="alert" className="keep-lines text-[13.5px] font-semibold">
          {"확인하는 사이 분류 정책이 바뀌어 경고가 달라졌어요.\n바뀐 내용을 보고 다시 확인해 주세요."}
        </p>
      )}
    </AskBar>
  );
});

/** 기록을 누른 뒤 보니 다른 자리에서 담은 것을 바꿨다(창구 함께 보기). 무엇이 바뀌었는지 보이고 다시 묻는다. */
export const ChangedBar = forwardRef<
  RecordBarHandle,
  { changes: readonly string[]; who: string | null; asked: unknown; from: number; to: number; room: string | null; pending: boolean; onBack: () => void; onConfirm: () => void }
>(function ChangedBar({ changes, who, asked, from, to, room, ...rest }, ref) {
  return (
    <AskBar ref={ref} title="그사이 담은 것이 바뀌었어요" items={changes} asked={asked} confirmLabel="바뀐 대로 기록" {...rest}>
      <p className="num text-[13.5px]">
        {who ? `${who}님이 바꿨어요. ` : ""}아직 기록하지 않았어요.
        {from !== to && (
          <span className="mt-1 block">
            합계 {formatPoints(from)}점 → <b className="font-bold">{formatPoints(to)}점</b>
          </span>
        )}
        {room && <span className="mt-1 block">{room}</span>}
      </p>
    </AskBar>
  );
});
