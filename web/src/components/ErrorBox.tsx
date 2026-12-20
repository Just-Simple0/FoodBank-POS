import type { ReactNode } from "react";
import { cn } from "../lib/cn";
import { Button } from "./Button";
import { Icon } from "./Icon";

/** 목록을 처음 불러오지 못했을 때 흔히 쓰는 다음 할 일. */
export const RETRY_HINT = "메인 PC가 켜져 있는지 확인한 뒤 다시 불러와 주세요.";

/**
 * 불러오지 못했을 때(4판): 빈 상태와 같은 자리에 빨간 네모 상자 하나. 끊긴 플러그 아이콘, 무엇을 못 불러왔는지,
 * 다음에 할 일, 상자 안의 「다시 불러오기」. 저장처럼 누른 일이 실패한 건 상자 대신 위쪽 빨간 알림(toastError)으로 알린다.
 */
export function ErrorBox({
  title,
  children = RETRY_HINT,
  onRetry,
  retrying = false,
  retryLabel = "다시 불러오기",
  className,
}: {
  title: ReactNode;
  children?: ReactNode;
  onRetry?: () => void;
  retrying?: boolean;
  retryLabel?: string;
  className?: string;
}) {
  return (
    <div role="alert" className={cn("mx-auto flex w-full max-w-[440px] flex-col items-center gap-2 rounded-panel bg-redbg px-8 pt-[30px] pb-[26px] text-center", className)}>
      <span className="mb-1 flex size-14 items-center justify-center rounded-full bg-surface text-red">
        <Icon name="unplug" size={28} />
      </span>
      <p className="keep-lines text-[17px] font-bold text-red">{title}</p>
      {children && <div className="keep-lines mb-2 text-[14px] text-red2">{children}</div>}
      {onRetry && (
        <Button icon="refresh" pending={retrying} onClick={onRetry} className="bg-surface hover:bg-btn">
          {retryLabel}
        </Button>
      )}
    </div>
  );
}
