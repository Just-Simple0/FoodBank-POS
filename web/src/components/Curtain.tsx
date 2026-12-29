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
 * 탭을 바꿀 때 새 내용 위를 스켈레톤으로 0.3초 덮는다(심플의 결정).
 * 새 내용은 그 밑에서 이미 다 움직인다: 초점·바코드·단축키·누르기가 그대로 들어가고, 무엇이든 치거나 누르면 바로 걷힌다.
 * 자료가 0.3초 안에 오지 않으면 걷힌 뒤 화면마다의 빈 자리가 이어서 보인다. 움직임 줄이기면 덮지 않는다.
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

/** 도구 줄 + 표. note는 표 위의 안내 줄(담당자의 고객), tools는 찾기 줄에 있는 것. */
function List({ note, tools = "filter" }: { note?: boolean; tools?: "filter" | "search" | "none" }) {
  return (
    <>
      {note && <Bone className="h-[45px] shrink-0 rounded-note" />}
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

/** 분류 정책: 긴 안내 줄 + 표 + 아래 줄. 분류 수는 많지 않아 화면을 다 채우지 않는다. */
function Policies() {
  return (
    <>
      {/* 긴 안내는 좁은 창에서 두 줄이 된다. */}
      <Bone className="h-[66px] shrink-0 rounded-note @min-[1080px]:h-[45px]" />
      <Box className="min-h-0 flex-1 overflow-hidden">
        <span className="block h-[42px] shrink-0 bg-surface2" />
        <span className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {times(9, (i) => (
            <span key={i} className="flex h-[57px] shrink-0 items-center border-t border-line2 px-4">
              <span className="flex w-[23.4%] shrink-0 items-center justify-between pr-8">
                <Bone light className="h-6 w-14" />
                <Bone light className="h-4 w-6" />
              </span>
              <span className="w-[13.3%] shrink-0">
                <Bone light className="h-6 w-16 rounded-ctl-sm" />
              </span>
              <span className="w-[24.3%] shrink-0">
                <Bone light className="h-[42px] w-[142px] max-w-[90%] rounded-ctl-sm" />
              </span>
              <Bone light className="h-9.5 w-[84px] rounded-ctl" />
            </span>
          ))}
        </span>
        <span className="block h-[59px] shrink-0 border-t border-line" />
      </Box>
    </>
  );
}

/** 내 요청: 안내 줄(반 화면에서도 한 줄) + 표. 열 폭은 RequestsTab과 같다. */
function Requests() {
  return (
    <>
      <Bone className="h-[45px] shrink-0 rounded-note" />
      <Box className="min-h-0 flex-1 overflow-hidden">
        <span className="block h-[42px] shrink-0 bg-surface2" />
        <Rows
          columns={[
            { cell: "w-[132px]", bone: "w-24" },
            { cell: "w-[160px]", bone: "w-20" },
            { cell: "max-[1439px]:min-w-0 max-[1439px]:flex-1 min-[1440px]:w-[340px]", bone: "w-36" },
            { cell: "min-w-0 flex-1 max-[1439px]:hidden", bone: "w-48" },
            { cell: "w-[452px] max-[1439px]:w-[340px] max-[1199px]:w-[290px]", bone: "w-32" },
          ]}
        />
        <span className="block h-[51px] shrink-0 border-t border-line" />
      </Box>
    </>
  );
}

/** 감사 기록: 안내 줄 + 찾기 칸과 고르개 둘 + 표(AuditTab과 같은 폭). */
function Audit() {
  return (
    <>
      <Bone className="h-[45px] shrink-0 rounded-note" />
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2.5">
        <Bone className="h-11.5 min-w-[200px] flex-1 basis-[240px] rounded-ctl" />
        <Bone className="h-11.5 w-[140px] rounded-ctl" />
        <Bone className="h-11.5 w-[190px] rounded-ctl" />
      </div>
      <List tools="none" />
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
          <span key={i} className="flex h-[50px] shrink-0 items-center border-b border-line2 pr-2">
            <span className="min-w-0 flex-1 px-4 @min-[1140px]:w-[440px] @min-[1140px]:flex-none">
              <Bone light className={cn("h-4 max-w-full", ["w-36", "w-24", "w-44"][i % 3])} />
            </span>
            <span className={cn(cell, "w-[124px] @min-[680px]:w-[140px] @min-[1140px]:w-[190px] @max-[520px]:hidden")}>
              <Bone light className="h-6 w-20" />
            </span>
            <span className={cn(cell, "w-[84px] @min-[680px]:w-[96px] @min-[1140px]:w-[130px] @max-[400px]:hidden")}>
              <Bone light className="ml-auto h-4 w-10" />
            </span>
            <span className={cn(cell, "w-[160px] @min-[680px]:w-[212px] @min-[1140px]:w-auto @min-[1140px]:flex-1")}>
              <Bone light className="h-4 w-28" />
            </span>
            <span className={cn(cell, "w-[136px] @min-[1140px]:w-[160px] @max-[680px]:hidden")}>
              <Bone light className="h-4 w-20" />
            </span>
          </span>
        ))}
      </Box>
    </>
  );
}

/** 표의 열: 칸 폭(그 화면의 열 정의와 같다. 폭이 없으면 남는 자리)과 그 안의 글 자리. */
type Column = { cell: string; bone: string; right?: boolean };
/** 열 폭을 정한 표의 줄들. 맨 끝은 스크롤 막대의 빈자리(DataTable). */
const Rows = ({ columns }: { columns: readonly Column[] }) => (
  <span className="flex min-h-0 flex-1 flex-col overflow-hidden">
    {times(20, (i) => (
      <span key={i} className="flex h-[50px] shrink-0 items-center border-b border-line2 pr-2">
        {columns.map((c, k) => (
          <span key={k} className={cn("shrink-0 px-4", c.cell)}>
            <Bone light className={cn("h-4 max-w-full", c.bone, c.right && "ml-auto")} />
          </span>
        ))}
      </span>
    ))}
  </span>
);

type RecordsTab = "provisions" | "visits" | "life";
const RECORD_COLUMNS: Record<RecordsTab, (manager: boolean) => Column[]> = {
  provisions: () => [
    { cell: "w-[170px]", bone: "w-28" },
    { cell: "w-[190px] min-[1800px]:w-[230px]", bone: "w-14" },
    { cell: "w-[124px] min-[1800px]:w-[136px] max-[1559px]:hidden", bone: "w-20" },
    { cell: "min-w-0 flex-1", bone: "w-36" },
    { cell: "w-[72px] min-[1800px]:w-[84px]", bone: "w-4", right: true },
    { cell: "w-[84px] min-[1800px]:w-[96px] max-[1279px]:hidden", bone: "w-8", right: true },
    { cell: "w-[88px] min-[1800px]:w-[100px]", bone: "w-10", right: true },
    { cell: "w-[130px] min-[1800px]:w-[160px] max-[1099px]:hidden", bone: "w-14" },
    { cell: "w-[190px] min-[1800px]:w-[262px] max-[1439px]:hidden", bone: "w-32" },
  ],
  visits: () => [
    { cell: "w-[170px]", bone: "w-14" },
    { cell: "w-[150px]", bone: "w-20" },
    { cell: "min-w-0 flex-1", bone: "w-52" },
  ],
  life: (manager) =>
    manager
      ? [
          { cell: "w-[120px] min-[1800px]:w-[180px] max-[1339px]:w-[92px] max-[1339px]:px-2.5!", bone: "w-14" },
          { cell: "w-[124px] min-[1800px]:w-[160px] max-[1339px]:w-[108px] max-[1339px]:px-2.5!", bone: "w-20" },
          { cell: "w-[164px] min-[1800px]:w-[200px] max-[1339px]:w-[148px] max-[1339px]:px-2.5!", bone: "w-28" },
          { cell: "w-[64px] min-[1800px]:w-[100px] max-[1339px]:w-[52px] max-[1339px]:px-2.5!", bone: "w-4" },
          { cell: "w-[194px] min-[1800px]:w-[240px] max-[1339px]:w-[160px] max-[1099px]:w-[118px] max-[1339px]:px-2.5!", bone: "w-24" },
          { cell: "min-w-0 flex-1 max-[1339px]:px-2.5!", bone: "w-20" },
          { cell: "w-[230px] max-[1339px]:w-[190px]", bone: "w-0" },
        ]
      : [
          { cell: "w-[120px] min-[1800px]:w-[180px]", bone: "w-14" },
          { cell: "w-[124px] min-[1800px]:w-[160px]", bone: "w-20" },
          { cell: "w-[164px] min-[1800px]:w-[200px]", bone: "w-28" },
          { cell: "min-w-0 flex-1", bone: "w-4" },
          { cell: "w-[230px]", bone: "w-0" },
        ],
};

/** 기록의 세 탭: 도구 줄 → 담당자의 안내 띠 → 표. 옆 줄로 들어올 때(stats)는 위의 숫자 카드까지. */
function Records({ tab, staff = false, stats = false }: { tab: RecordsTab; staff?: boolean; stats?: boolean }) {
  const columns = RECORD_COLUMNS[tab](!staff);
  return (
    <>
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
      {/* 줄이 넘어가는 자리도 같게, 조각마다 진짜와 같은 폭(ToolRow). */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2.5">
        <Bone className="h-11.5 min-w-[180px] shrink grow-[999] basis-[240px] rounded-ctl max-[1100px]:basis-[180px]" />
        <Bone className="h-11.5 w-[150px] rounded-ctl" />
        <Bone className="h-5.5 w-[94px]" />
        {tab !== "life" && <Bone className="h-11.5 w-[370px] rounded-ctl max-[1100px]:w-[330px]" />}
        <span className="flex grow flex-wrap items-center gap-x-3 gap-y-2.5">
          <Bone className={cn("rounded-note", { provisions: "h-[44.5px] w-[342px]", visits: "h-[44.5px] w-[372px]", life: "h-11.5 w-[421px]" }[tab])} />
          <Bone className="ml-auto h-10.5 w-[135px] rounded-ctl" />
        </span>
      </div>
      {staff && <Bone className="h-[45px] shrink-0 rounded-note" />}
      <Box className="min-h-0 flex-1 overflow-hidden">
        <span className="block h-[42px] shrink-0 bg-surface2" />
        <Rows columns={columns} />
        <span className="block h-[51px] shrink-0 border-t border-line" />
      </Box>
    </>
  );
}

/**
 * 오늘. 여섯 카드의 줄 나눔은 DashboardPage와 같고, 켠 더 볼 카드(extras)가 있으면 위 카드가 조금 낮아지고 맨 아래 한 줄이 붙는다.
 * 좁은 창에서는 줄이 화면을 나눠 갖지 않고 내용만큼 높아 화면째 넘긴다. 그 높이는 카드마다 다른 글에서 나와 재어 적는다.
 */
function Today({ extras = 0 }: { extras?: number }) {
  return (
    // 아래 안내 줄만큼 비워 카드 높이를 맞춘다.
    <div className="mb-[36px] flex min-h-0 flex-1 flex-col gap-3.5">
      <div
        className={cn(
          "grid flex-1 grid-cols-2 gap-3.5 @min-[1040px]:min-h-0 @min-[1040px]:grid-cols-[1.5fr_1fr_1fr]",
          extras
            ? "auto-rows-[minmax(290px,1fr)] @min-[1040px]:auto-rows-auto @min-[1040px]:grid-rows-[minmax(0,1.25fr)_minmax(0,1fr)]"
            : "auto-rows-[minmax(328px,1fr)] @min-[1040px]:auto-rows-auto @min-[1040px]:grid-rows-[minmax(0,1.3fr)_minmax(0,1fr)]",
        )}
      >
        {times(6, (i) => (
          <Box key={i} className={extras ? "gap-2.5 px-[26px] py-4" : undefined}>
            <Bone light className="h-5 w-32 shrink-0" />
            <Bone light className="h-11 w-40 shrink-0" />
            <Bone light className="min-h-0 w-full flex-1 rounded-ctl" />
          </Box>
        ))}
      </div>
      {extras > 0 && (
        <div className={cn("grid shrink-0 gap-3.5", { 1: "grid-cols-1", 2: "grid-cols-2", 3: "grid-cols-2 @max-[1040px]:[&>:last-child]:col-span-2 @min-[1040px]:grid-cols-3" }[extras])}>
          {times(extras, (i) => (
            <Box key={i} className="h-[133px] gap-3 px-[22px] py-3.5">
              <Bone light className="h-5 w-32" />
              <Bone light className="h-8 w-24" />
              <Bone light className="h-4 w-3/5" />
            </Box>
          ))}
        </div>
      )}
    </div>
  );
}

/** 물품 제공. 칸 나눔은 ProvideTab과 같다: 좁으면 대기 줄이 위에 가로로, 넓으면 왼쪽부터 대기 → 담기 → 점수·기록. */
function Counter() {
  return (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_300px] grid-rows-[auto_minmax(0,1fr)] gap-[18px] @max-[699px]:grid-cols-[minmax(0,1fr)_240px] @max-[699px]:gap-3 @min-[1000px]:grid-cols-[minmax(0,1fr)_360px] @min-[1180px]:grid-cols-[300px_minmax(0,1fr)_400px] @min-[1180px]:grid-rows-[minmax(0,1fr)]">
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
          // 둘째(이 PC)가 조금 더 높다.
          <Box key={i} className={cn("gap-4 p-[22px]", i === 1 && "min-h-[228px]")}>
            <Bone light className="h-5 w-24" />
            {times(4, (k) => (
              <Bone light key={k} className="h-4 w-3/4" />
            ))}
          </Box>
        ))}
      </div>
      <Box className="min-h-[280px] gap-4 self-start p-[22px] max-[1199px]:self-stretch min-[1200px]:w-[560px]">
        <Bone light className="h-5 w-24" />
        {times(4, (k) => (
          <Bone light key={k} className="h-4 w-3/4" />
        ))}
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
  noted: <List note tools="search" />,
  requests: <Requests />,
  /** 분류 정책: 긴 안내 줄 + 표. */
  policies: <Policies />,
  audit: <Audit />,
  products: <Products />,
  "records/provisions": <Records tab="provisions" />,
  "records/provisions/staff": <Records tab="provisions" staff />,
  "records/visits": <Records tab="visits" />,
  "records/visits/staff": <Records tab="visits" staff />,
  "records/life": <Records tab="life" />,
  "records/life/staff": <Records tab="life" staff />,
  cards: <Cards />,
  counter: <Counter />,
  exchange: <Exchange />,
  alerts: <Alerts />,
  data: <Data />,
};
const SCREENS: Record<string, ReactNode> = {
  "": <Today />,
  "/1": <Today extras={1} />,
  "/2": <Today extras={2} />,
  "/3": <Today extras={3} />,
  provision: PANELS.counter,
  "customers/staff": PANELS.noted,
  products: PANELS.products,
  records: <Records stats tab="provisions" />,
  "records/staff": <Records stats tab="provisions" staff />,
  "records/visits": <Records stats tab="visits" />,
  "records/visits/staff": <Records stats tab="visits" staff />,
  "records/life": <Records stats tab="life" />,
  "records/life/staff": <Records stats tab="life" staff />,
  me: PANELS.cards,
  "me/requests": PANELS.requests,
  "admin/alerts": PANELS.alerts,
  "admin/data": PANELS.data,
  "admin/audit": PANELS.audit,
};

/** 주소와 역할로 열릴 화면을 가려 스켈레톤을 고른다. 모양이 탭마다 하나면 탭 이름 그대로. extras는 오늘 화면에 켜 둔 더 볼 카드의 수. */
export function viewOf(pathname: string, manager: boolean, extras = 0): string {
  const [tab = "", sub = ""] = pathname.split("/").slice(1);
  if (tab === "") return extras > 0 ? `/${extras}` : "";
  const inner = `${tab}/${sub}`;
  const view = inner in SCREENS ? inner : tab;
  // 담당자에게만 안내 띠가 있거나 열이 다른 화면.
  return !manager && `${view}/staff` in SCREENS ? `${view}/staff` : view;
}
