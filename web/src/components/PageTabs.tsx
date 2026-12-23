import * as m from "motion/react-m";
import { Tabs } from "radix-ui";
import { createContext, useContext, useId, type ComponentProps, type ReactNode } from "react";
import { cn } from "../lib/cn";
import { markMotion, useMoves } from "./Motion";

/** 밑줄이 같은 묶음 안에서만 옮겨 가게 하는 이름. */
const LineContext = createContext("");

/**
 * 페이지 안 나눔(4판): 제목 줄 오른쪽의 밑줄 탭. 고른 탭은 숲색 굵은 글자에 솔색 밑줄.
 * radix Tabs.Root 안에서 쓴다. 키보드: ←→로 옮기고 Enter·Space로 연다(activationMode="manual").
 */
export function PageTabList({ className, ...rest }: ComponentProps<typeof Tabs.List>) {
  return (
    <LineContext value={useId()}>
      {/* 탭의 양옆 여백만큼 밖으로 내어, 첫·끝 글자가 줄 끝에 맞는다. */}
      <Tabs.List className={cn("-mx-2 flex gap-1.5 overflow-x-auto", className)} {...rest} />
    </LineContext>
  );
}

export function PageTab({ className, children, ...rest }: ComponentProps<typeof Tabs.Trigger>) {
  return (
    <Tabs.Trigger
      asChild
      className={cn(
        "relative inline-flex shrink-0 items-center px-2.5 pt-1 pb-2.5 text-[15px] touch:pt-3 font-semibold whitespace-nowrap text-mut transition-colors duration-150 ease-out hover:text-forest",
        // 줄이 가로로 넘칠 때 스크롤하는 상자라 바깥에 그린 초점 테두리는 위아래가 잘린다. 안쪽에 그리고, 글자에 붙지 않게 양옆을 비워 둔다(밑줄은 글자 폭).
        "rounded-key focus-visible:-outline-offset-[2.5px]",
        "data-[state=active]:font-extrabold data-[state=active]:text-forest",
        className,
      )}
      {...rest}
    >
      <TabButton>{children}</TabButton>
    </Tabs.Trigger>
  );
}

/** 탭 단추. 고른 탭인지는 radix가 넘겨주는 data-state로 안다. */
function TabButton({ children, ...rest }: ComponentProps<"button"> & { "data-state"?: string }) {
  const line = useContext(LineContext);
  const moves = useMoves();
  return (
    <button {...rest}>
      {children}
      {rest["data-state"] === "active" && <m.span aria-hidden className="absolute inset-x-2 bottom-0 h-[3px] rounded-t-[3px] bg-pine" {...markMotion(moves, `${line}-line`, String(rest.id))} />}
    </button>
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
