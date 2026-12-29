import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ThisPc } from "../api/me";
import { Button } from "../components/Button";
import { GiftBox } from "../components/Icon";
import { cn } from "../lib/cn";
import { useDocumentTitle } from "../lib/useDocumentTitle";

/** 왼쪽 띠 아래에 적는 것(이 PC, 고른 직원). */
export interface WhoRow {
  label: string;
  value: string;
}

/** 띠의 옅은 무늬: 선물 상자 로고를 크게 선으로. */
function Motif() {
  return (
    <svg aria-hidden focusable="false" viewBox="0 0 24 24" className="absolute top-[280px] -right-[150px] size-[420px] fill-none stroke-on-line opacity-30" strokeWidth={0.22}>
      {[
        [2, 2],
        [12.5, 2],
        [2, 12.5],
        [12.5, 12.5],
      ].map(([x, y]) => (
        <rect key={`${x}-${y}`} x={x} y={y} width="9.5" height="9.5" rx="1.6" />
      ))}
    </svg>
  );
}

/**
 * 문 앞 화면의 틀(4판): 왼쪽 숲색 띠(앱의 옆 줄을 넓힌 것)와 오른쪽 안내. 접속·PIN 화면이 모두 이 틀을 쓴다.
 * 왼쪽 띠에는 이 PC의 이름만 적는다. 등록 안 됐거나 멈춘 PC면 비워 둔다.
 */
export function DoorFrame({ who, sideNote, wide = false, children }: { who?: WhoRow[]; sideNote?: string; wide?: boolean; children: ReactNode }) {
  return (
    <div className="door flex min-h-dvh max-[759px]:flex-col">
      <aside
        aria-label="접속 정보"
        className="sticky top-0 h-dvh w-(--door-w) shrink-0 overflow-hidden bg-forest text-on max-[759px]:relative max-[759px]:h-auto"
      >
        <Motif />
        <div className="relative flex h-full flex-col gap-8 overflow-y-auto p-14 pb-[52px] max-[1399px]:p-10 max-[1099px]:p-7 max-[759px]:gap-5">
          <p translate="no" className="flex items-center gap-3.5 text-[22px] font-extrabold tracking-[-0.02em]">
            <GiftBox size={40} />
            FoodBank POS
          </p>
          {who && who.length > 0 && (
            <div className="mt-auto flex flex-col gap-[22px]">
              <dl className="flex flex-col gap-4">
                {who.map((w) => (
                  <div key={w.label}>
                    <dt className="text-[13px] text-on-soft">{w.label}</dt>
                    <dd translate="no" className="mt-[3px] text-[18px] font-bold break-words">
                      {w.value}
                    </dd>
                  </div>
                ))}
              </dl>
              {sideNote && <p className="keep-lines max-w-[380px] border-t border-on-line pt-4 text-[14.5px] leading-[1.6] text-on-soft">{sideNote}</p>}
            </div>
          )}
        </div>
      </aside>
      <main className="flex min-w-0 flex-1 items-center px-[140px] py-12 max-[1399px]:px-16 max-[1099px]:px-10 max-[759px]:items-start max-[759px]:px-6">
        <div className={cn("flex w-full flex-col", wide ? "max-w-[1000px]" : "max-w-[640px]")}>{children}</div>
      </main>
    </div>
  );
}

interface StateLayoutProps {
  tag: ReactNode;
  title: string;
  /** 설명 문단들. 글 안의 \n은 줄바꿈으로 둔다. */
  text?: ReactNode[];
  children?: ReactNode;
  who?: WhoRow[];
  sideNote?: string;
  wide?: boolean;
}

/** 앱을 쓸 수 없거나 들어가기 전에 보이는 한 장짜리 안내. 무슨 일인지, 누가 무엇을 하면 되는지만 말한다. */
export function StateLayout({ tag, title, text, children, ...frame }: StateLayoutProps) {
  useDocumentTitle(title);
  return (
    <DoorFrame {...frame}>
      <div className="self-start [&>span]:h-7 [&>span]:px-[11px] [&>span]:text-[14px]">{tag}</div>
      <h1 className="mt-4 text-[38px] leading-[1.32] font-extrabold tracking-[-0.03em] text-balance text-forest max-[1099px]:text-[30px]">{title}</h1>
      {text && (
        <div className="mt-[18px] flex flex-col gap-2.5 text-[18px] leading-[1.65] text-pretty text-ink2 max-[1099px]:text-[16.5px]">
          {text.map((t, i) => (
            <p key={i} className="keep-lines">
              {t}
            </p>
          ))}
        </div>
      )}
      {children}
    </DoorFrame>
  );
}

/** 안내 아래의 단추 줄. */
export function DoorActions({ children }: { children: ReactNode }) {
  return <div className="mt-8 flex flex-wrap items-center gap-2.5">{children}</div>;
}

/**
 * 막힌 화면의 하나뿐인 단추(다시 확인·다시 시도). 커서가 처음부터 여기에 있어 Enter로 바로 눌린다.
 * 눌러도 달라진 것이 없으면 화면이 그대로라 안 눌린 듯 보인다. 답이 오면 옆에 결과(still)를 적는다.
 */
export function RetryButton({ children, onClick, pending, still }: { children: string; onClick: () => Promise<unknown>; pending: boolean; still: string }) {
  const [answered, setAnswered] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return (
    <DoorActions>
      <Button
        autoFocus
        variant="primary"
        size="lg"
        keys={["Enter"]}
        onClick={() => {
          setAnswered(false);
          // 상태가 바뀌었으면 그 화면이 먼저 그려져 이 단추는 없어진다. 남아 있으면 그대로인 것이다.
          void onClick().then(() => setTimeout(() => alive.current && setAnswered(true)));
        }}
        pending={pending}
      >
        {children}
      </Button>
      <p role="status" className="ml-1.5 text-[15px] text-ink2">
        {answered && still}
      </p>
    </DoorActions>
  );
}

/** 왼쪽 띠에 적는 이 PC의 이름. */
export const whoOf = (pc: ThisPc): WhoRow[] => [{ label: "이 PC", value: pc.name }];

/** 처음 열 때, 또는 사람이 바뀐 직후: 결과가 오면 맞는 화면으로 한 번에 바뀐다. 쓸 수 없는 메뉴를 잠깐이라도 보이지 않게 틀만 그린다. */
export function Checking({ pc }: { pc?: ThisPc }) {
  return (
    <DoorFrame who={pc && whoOf(pc)}>
      <DoorWait>이 PC를 확인하고 있어요…</DoorWait>
    </DoorFrame>
  );
}

export function DoorWait({ children, className }: { children: string; className?: string }) {
  return (
    <div role="status" className={cn("flex items-center gap-3.5 text-[19px] text-mut", className)}>
      <span aria-hidden className="inline-block size-[22px] shrink-0 animate-spin rounded-full border-[2.5px] border-pine border-r-transparent" />
      <span>{children}</span>
    </div>
  );
}
