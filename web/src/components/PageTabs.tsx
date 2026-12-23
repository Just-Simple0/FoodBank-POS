import { Tabs } from "radix-ui";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "../lib/cn";

/**
 * 페이지 안 나눔(4판): 제목 줄 오른쪽의 밑줄 탭. 고른 탭은 숲색 굵은 글자에 솔색 밑줄.
 * radix Tabs.Root 안에서 쓴다. 키보드: ←→로 옮기고 Enter·Space로 연다(activationMode="manual").
 */
export function PageTabList({ className, ...rest }: ComponentProps<typeof Tabs.List>) {
  return <Tabs.List className={cn("flex gap-[22px] overflow-x-auto", className)} {...rest} />;
}

export function PageTab({ className, children, ...rest }: ComponentProps<typeof Tabs.Trigger>) {
  return (
    <Tabs.Trigger
      className={cn(
        "relative inline-flex shrink-0 items-center px-0.5 pt-1 pb-2.5 text-[15px] font-semibold whitespace-nowrap text-mut transition-colors duration-150 ease-out hover:text-forest",
        // 줄이 가로로 넘칠 때 스크롤하는 상자라 바깥에 그린 초점 테두리는 위아래가 잘린다. 안쪽에 그린다.
        "focus-visible:-outline-offset-[2.5px]",
        "data-[state=active]:font-extrabold data-[state=active]:text-forest",
        "data-[state=active]:after:absolute data-[state=active]:after:inset-x-0 data-[state=active]:after:bottom-0 data-[state=active]:after:h-[3px] data-[state=active]:after:rounded-t-[3px] data-[state=active]:after:bg-pine",
        className,
      )}
      {...rest}
    >
      {children}
    </Tabs.Trigger>
  );
}

/** 탭 옆 처리할 일 수(당근색). n이 0이면 그리지 않는다. what은 화면 읽기 프로그램용(예: "승인 대기"). */
export function CountBadge({ n, what, className }: { n: number | undefined; what: ReactNode; className?: string }) {
  if (!n) return null;
  return (
    <span
      className={cn(
        "num ml-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-carrot px-1.5 text-[12px] font-extrabold text-ink",
        className,
      )}
    >
      <span className="sr-only">{what}</span>
      {` ${n > 99 ? "99+" : n}`}
      <span className="sr-only">건</span>
    </span>
  );
}
