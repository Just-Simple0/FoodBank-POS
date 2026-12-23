import { Tabs } from "radix-ui";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "../lib/cn";
import { canMove, DUR } from "../lib/motion";

/** 스켈레톤이 화면을 덮고 있는지. 처음 그릴 때의 움직임(그래프 등)은 걷힌 뒤에 시작한다. */
const CoveredContext = createContext(false);

/** 내용이 보이게 된 때 한 번 부른다. 스켈레톤이 덮고 있으면 걷히기 시작할 때까지 기다린다. */
export function useEntrance(run: () => void | (() => void)) {
  const covered = useContext(CoveredContext);
  const latest = useRef(run);
  useLayoutEffect(() => {
    latest.current = run;
  });
  useLayoutEffect(() => {
    if (!covered) return latest.current();
  }, [covered]);
}

/**
 * 탭을 바꿀 때 새 내용 위를 스켈레톤으로 0.5초 덮는다(심플의 결정).
 * 새 내용은 그 밑에서 이미 다 움직인다: 초점·바코드·단축키·누르기가 그대로 들어가고, 무엇이든 치거나 누르면 바로 걷힌다.
 * 자료가 0.5초 안에 오지 않으면 걷힌 뒤 화면마다의 빈 자리가 이어서 보인다. 움직임 줄이기면 덮지 않는다.
 */
function Cover({ tab, shape, className, children }: { tab: string; shape: ReactNode; className: string; children: ReactNode }) {
  const outer = useContext(CoveredContext);
  const [now, setNow] = useState<{ tab: string; state: "on" | "lifting" | "off" }>({ tab, state: "off" });
  // 새 내용을 그리는 바로 그때 덮는다(효과에서 하면 새 내용이 한 장면 먼저 보인다).
  if (now.tab !== tab) setNow({ tab, state: canMove() ? "on" : "off" });
  const { state } = now;

  useEffect(() => {
    if (state === "off") return;
    const next = () => setNow((n) => (n.state === state ? { ...n, state: state === "on" ? "lifting" : "off" } : n));
    const timer = window.setTimeout(next, state === "on" ? DUR.skeleton : DUR.base);
    if (state === "lifting") return () => window.clearTimeout(timer);
    window.addEventListener("keydown", next, true);
    window.addEventListener("pointerdown", next, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", next, true);
      window.removeEventListener("pointerdown", next, true);
    };
  }, [state, tab]);

  return (
    <CoveredContext value={outer || state === "on"}>
      {children}
      {state !== "off" && (
        <div
          key={`curtain-${tab}`}
          aria-hidden
          data-curtain={state}
          className={cn("pointer-events-none absolute z-30 overflow-hidden bg-bg transition-opacity duration-(--dur-base) ease-out", state === "lifting" && "opacity-0", className)}
        >
          {shape}
        </div>
      )}
    </CoveredContext>
  );
}

/**
 * 옆 줄의 탭을 바꿀 때. 제목 줄(위 여백 18 + 높이 53)과 그 나눔 줄 아래부터 덮는다.
 * view는 그 탭에서 열리는 화면(viewOf). 역할이나 안쪽 탭에 따라 모양이 다른 곳만 tab과 다르다.
 */
export function Curtain({ tab, view = tab, children }: { tab: string; view?: string; children: ReactNode }) {
  return (
    <Cover
      tab={tab}
      className="inset-x-0 top-[72px] bottom-0 px-[22px] pt-[19px] pb-[18px]"
      // 창구처럼 본문 폭을 보고 배치를 바꾸는 화면과 같은 폭에서 바뀌게 @container를 둔다.
      shape={<div className="@container flex h-[calc(100dvh-109px)] flex-col gap-3.5">{SCREENS[view] ?? <List />}</div>}
    >
      {children}
    </Cover>
  );
}

/** 화면 안의 밑줄 탭 내용. value는 지금 고른 탭이고, 바뀌면 이 자리만 덮는다. 처음 열 때는 덮지 않는다(옆 줄의 탭이 덮는다). */
export function TabPanel({ value, shape = "list", className, children }: { value: string; shape?: keyof typeof PANELS; className?: string; children: ReactNode }) {
  return (
    <Tabs.Content value={value} tabIndex={-1} className={cn("relative outline-none", className)}>
      {/* 카드 그림자까지 가리게 조금 넘친다. */}
      <Cover tab={value} className="-inset-1.5 p-1.5" shape={<div className="@container flex h-full flex-col gap-3.5">{PANELS[shape]}</div>}>
        {children}
      </Cover>
    </Tabs.Content>
  );
}

const Bone = ({ className, light = false }: { className: string; light?: boolean }) => <span className={cn("block animate-pulse rounded-key", light ? "bg-surface2" : "bg-fillh", className)} />;
const Box = ({ className = "gap-4 p-[26px]", children }: { className?: string; children?: ReactNode }) => <div className={cn("flex min-w-0 flex-col rounded-panel bg-surface shadow-card", className)}>{children}</div>;
const times = (n: number, f: (i: number) => ReactNode) => Array.from({ length: n }, (_, i) => f(i));

/** 도구 줄 + 표. note는 표 위의 안내 줄(담당자의 고객·내 요청), tools는 찾기 줄에 있는 것. */
function List({ stats = false, note, tools = "filter" }: { stats?: boolean; note?: "short" | "long"; tools?: "filter" | "search" | "none" }) {
  return (
    <>
      {/* 긴 안내는 좁은 창에서 두 줄이 된다. */}
      {note && <Bone className={cn("shrink-0 rounded-note", note === "long" ? "h-[66px] @min-[1080px]:h-[45px]" : "h-[45px]")} />}
      {stats && (
        <div className="grid shrink-0 grid-cols-3 gap-3.5">
          {times(3, (i) => (
            <Box key={i} className="h-[103px] gap-3 p-[18px]">
              <Bone light className="h-4 w-32" />
              <Bone light className="h-7 w-20" />
            </Box>
          ))}
        </div>
      )}
      {tools !== "none" && (
        <div className="flex shrink-0 gap-3">
          <Bone className="h-11.5 flex-1 rounded-ctl" />
          {tools === "filter" && <Bone className="h-11.5 w-64 rounded-ctl" />}
        </div>
      )}
      <Box className="min-h-0 flex-1 overflow-hidden">
        <span className="block h-11 shrink-0 bg-surface2" />
        {times(20, (i) => (
          <span key={i} className="flex h-[50px] shrink-0 items-center gap-10 border-b border-line2 px-4">
            <Bone light className="h-4 w-24" />
            <Bone light className="h-4 w-36" />
            <Bone light className={cn("h-4", ["w-56", "w-40", "w-48"][i % 3])} />
            <Bone light className="ml-auto h-4 w-24" />
          </span>
        ))}
      </Box>
    </>
  );
}

/** 상품 목록. 칸 나눔과 열 폭은 ProductListTab과 같다. */
function Products() {
  const cell = "shrink-0 px-4";
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-3">
        <Bone className="h-11.5 min-w-0 flex-1 basis-56 rounded-ctl" />
        <Bone className="h-11.5 w-[200px] rounded-ctl max-[1199px]:w-40" />
        <span className="ml-2 flex gap-3 max-[1199px]:ml-auto">
          {["w-[128px]", "w-[128px]", "w-[110px]", "w-[114px]"].map((w, i) => (
            <Bone key={i} className={cn("h-10.5 rounded-ctl", w)} />
          ))}
        </span>
      </div>
      <Box className="min-h-0 flex-1 overflow-hidden">
        <span className="block h-[42px] shrink-0 bg-surface2" />
        {times(20, (i) => (
          <span key={i} className="flex h-[50px] shrink-0 items-center border-b border-line2">
            <span className="min-w-0 flex-1 px-4 @min-[980px]:w-[440px] @min-[980px]:flex-none">
              <Bone light className={cn("h-4 max-w-full", ["w-36", "w-24", "w-44"][i % 3])} />
            </span>
            <span className={cn(cell, "w-[124px] @min-[680px]:w-[140px] @min-[980px]:w-[190px] @max-[520px]:hidden")}>
              <Bone light className="h-6 w-20" />
            </span>
            <span className={cn(cell, "w-[84px] @min-[680px]:w-[96px] @min-[980px]:w-[130px] @max-[400px]:hidden")}>
              <Bone light className="ml-auto h-4 w-10" />
            </span>
            <span className={cn(cell, "w-[160px] @min-[680px]:w-[212px] @min-[980px]:w-auto @min-[980px]:flex-1")}>
              <Bone light className="h-4 w-28" />
            </span>
            <span className={cn(cell, "w-[136px] @min-[980px]:w-[160px] @max-[680px]:hidden")}>
              <Bone light className="h-4 w-20" />
            </span>
          </span>
        ))}
      </Box>
    </>
  );
}

function Today() {
  return (
    // 아래 안내 줄만큼 비워 카드 높이를 맞춘다.
    <div className="mb-[36px] grid flex-1 grid-cols-2 grid-rows-3 gap-3.5 min-[1300px]:grid-cols-[1.5fr_1fr_1fr] min-[1300px]:grid-rows-[1.3fr_1fr]">
      {times(6, (i) => (
        <Box key={i}>
          <Bone light className="h-5 w-32" />
          <Bone light className="h-11 w-40" />
          <Bone light className="min-h-0 w-full flex-1 rounded-ctl" />
        </Box>
      ))}
    </div>
  );
}

/** 물품 제공. 칸 나눔은 ProvideTab과 같다: 좁으면 대기 줄이 위에 가로로, 넓으면 왼쪽부터 대기 → 담기 → 점수·기록. */
function Counter() {
  return (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_300px] grid-rows-[auto_minmax(0,1fr)] gap-[18px] @min-[1000px]:grid-cols-[minmax(0,1fr)_360px] @min-[1180px]:grid-cols-[300px_minmax(0,1fr)_400px] @min-[1180px]:grid-rows-[minmax(0,1fr)]">
      <div className="col-span-2 grid grid-cols-[260px_minmax(0,1fr)] gap-3 @min-[1180px]:col-span-1 @min-[1180px]:flex @min-[1180px]:flex-col">
        <div className="flex flex-col gap-3">
          <Bone className="h-6 w-28" />
          <Bone className="h-11.5 rounded-ctl" />
        </div>
        <Box className="h-[93px] w-[220px] p-4 @min-[1180px]:w-auto">
          <Bone light className="h-5 w-24" />
        </Box>
      </div>
      <div className="flex min-h-0 min-w-0 flex-col gap-3">
        {/* 고객 머리. 좁으면 지난 제공이 둘째 줄로 내려간다. */}
        <Bone className="h-[82px] shrink-0 rounded-panel @min-[1420px]:h-14" />
        {/* 상품 칸과 수량 칸: 위는 수량 이름표, 아래는 담았다는 글의 자리. */}
        <div className="flex shrink-0 gap-3 pt-[26px] pb-[27px]">
          <Bone className="h-16 flex-1 rounded-ctl-lg" />
          <Bone className="h-16 w-24 rounded-ctl-lg" />
        </div>
        <Box className="min-h-0 flex-1 gap-4 p-[26px]">{times(3, (i) => <Bone light key={i} className="h-7 w-full" />)}</Box>
      </div>
      <div className="flex min-h-0 min-w-0 flex-col gap-3">
        <Box className="h-[196px] gap-4 p-[18px] @min-[1000px]:h-[214px] @min-[1180px]:h-[226px]">
          <Bone light className="h-10 w-32" />
          <Bone light className="flex-1" />
        </Box>
        <Bone className="mt-auto h-14.5 rounded-ctl-lg" />
      </div>
    </div>
  );
}

function Cards() {
  return (
    <div className="flex flex-1 flex-col gap-5 min-[1200px]:flex-row">
      <div className="flex shrink-0 flex-col gap-3.5 min-[1200px]:w-[560px]">
        {times(2, (i) => (
          <Box key={i} className="gap-4 p-[22px]">
            <Bone light className="h-5 w-24" />
            {times(4, (k) => (
              <Bone light key={k} className="h-4 w-3/4" />
            ))}
          </Box>
        ))}
      </div>
      <Box className="flex-1 gap-4 p-[22px]">
        <Bone light className="h-5 w-24" />
        <Bone light className="min-h-0 flex-1" />
      </Box>
    </div>
  );
}

/** 관리 › 알림: 왼쪽 프로그램 버전, 오른쪽 알림 목록. 좁으면 위아래로(NotificationsTab과 같은 폭에서 바뀐다). */
function Alerts() {
  return (
    <div className="grid min-h-0 flex-1 gap-5 max-[1279px]:grid-rows-[auto_minmax(360px,1fr)] min-[1280px]:grid-cols-[clamp(340px,34%,560px)_minmax(0,1fr)] min-[1280px]:grid-rows-[minmax(0,1fr)]">
      <Box className="h-[165px] gap-4 self-start px-[22px] pt-4 pb-[18px] max-[1279px]:w-full">
        <Bone light className="h-6 w-28" />
        <Bone light className="h-4 w-4/5" />
        <Bone light className="h-5 w-1/2" />
        <Bone light className="h-5 w-2/3" />
      </Box>
      <Box className="min-h-0 gap-4 overflow-hidden px-[22px] pt-4 pb-[18px]">
        <Bone light className="h-6 w-20" />
        <Bone light className="h-4 w-1/2" />
        {times(6, (i) => (
          <Bone light key={i} className="h-11 w-full shrink-0" />
        ))}
      </Box>
    </div>
  );
}

/** 관리 › 데이터 관리: 위에 받는 일 둘, 아래에 지우는 일 하나. 좁으면 셋을 차례로(DataTab과 같은 폭에서 바뀐다). */
function Data() {
  const card = (key: string, className: string) => (
    <Box key={key} className={cn("gap-4 px-[22px] pt-4 pb-[18px]", className)}>
      <Bone light className="h-6 w-32" />
      <Bone light className="h-4 w-3/5" />
      <Bone light className="min-h-0 flex-1" />
    </Box>
  );
  return (
    <div className="grid min-h-0 flex-1 content-start gap-4 overflow-hidden min-[1680px]:grid-cols-2">
      {card("excel", "h-[246px] min-[1680px]:h-auto")}
      {card("full", "h-[300px]")}
      {card("old", "h-[260px] min-[1680px]:col-span-2")}
    </div>
  );
}

/** 물품 교환: 고객 찾기 칸(위에 이름표)과 빈 판. */
function Exchange() {
  return (
    <>
      <div className="flex shrink-0 flex-col gap-1.5">
        <Bone className="h-5 w-24" />
        <Bone className="h-11.5 w-[360px] rounded-ctl" />
      </div>
      <Box className="flex-1 gap-4 p-[26px]" />
    </>
  );
}

const PANELS = {
  list: <List />,
  /** 담당자의 고객 탭: 안내 줄 + 찾기 칸 + 표. */
  noted: <List note="short" tools="search" />,
  /** 내 요청, 분류 정책: 안내 줄 + 표. */
  requests: <List note="long" tools="none" />,
  products: <Products />,
  cards: <Cards />,
  counter: <Counter />,
  exchange: <Exchange />,
  alerts: <Alerts />,
  data: <Data />,
};
const SCREENS: Record<string, ReactNode> = {
  "": <Today />,
  provision: PANELS.counter,
  "customers/staff": PANELS.noted,
  products: PANELS.products,
  records: <List stats />,
  me: PANELS.cards,
  "me/requests": PANELS.requests,
  "admin/alerts": PANELS.alerts,
  "admin/data": PANELS.data,
};

/** 주소와 역할로 열릴 화면을 가려 스켈레톤을 고른다. 모양이 탭마다 하나면 탭 이름 그대로. */
export function viewOf(pathname: string, manager: boolean): string {
  const [tab = "", sub = ""] = pathname.split("/").slice(1);
  if (tab === "customers" && !manager) return "customers/staff";
  const view = `${tab}/${sub}`;
  return view in SCREENS ? view : tab;
}
