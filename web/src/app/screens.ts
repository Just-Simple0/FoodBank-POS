import type { IconName } from "../components/Icon";

/** 전체 찾기에서 갈 수 있는 화면(탭 › 안쪽 탭). 안쪽 탭은 각 화면이 주소로 고른다. */
export interface Screen {
  /** 화면에 보이는 이름. 안쪽 탭이 있으면 "탭 › 안쪽 탭". */
  label: string;
  to: string;
  icon: IconName;
  managerOnly?: boolean;
  /** 담당자에게만 있는 화면(책임자는 요청을 보내지 않는다). */
  staffOnly?: boolean;
  /** 찾기 칸이 있는 탭(#103). 찾을 말을 주소(?q=)로 받는지, 방문 기록에 함께 두는 값으로 받는지(lib/useFind.ts). */
  find?: "q" | "state";
}

export const SCREENS: Screen[] = [
  { label: "오늘", to: "/", icon: "home" },
  { label: "창구 › 물품 제공", to: "/provision", icon: "scan" },
  { label: "창구 › 물품 교환", to: "/provision?tab=exchange", icon: "scan" },
  { label: "고객", to: "/customers", icon: "user", find: "q" },
  { label: "상품 › 상품", to: "/products", icon: "box", find: "q" },
  { label: "상품 › 분류 정책", to: "/products?tab=policies", icon: "box" },
  { label: "기록 › 제공 내역", to: "/records", icon: "chart", find: "state" },
  { label: "기록 › 방문 일자", to: "/records/visits", icon: "chart", find: "state" },
  { label: "기록 › 생명사랑", to: "/records/life", icon: "chart", find: "state" },
  { label: "내 정보 › 내 요청", to: "/me/requests", icon: "user", staffOnly: true },
  { label: "내 정보 › 계정", to: "/me", icon: "user" },
  { label: "관리 › 승인 요청", to: "/admin", icon: "gear", managerOnly: true },
  { label: "관리 › 직원", to: "/admin/users", icon: "gear", managerOnly: true, find: "state" },
  { label: "관리 › PC", to: "/admin/devices", icon: "gear", managerOnly: true },
  { label: "관리 › 알림", to: "/admin/alerts", icon: "gear", managerOnly: true },
  { label: "관리 › 데이터 관리", to: "/admin/data", icon: "gear", managerOnly: true },
  { label: "관리 › 감사 기록", to: "/admin/audit", icon: "gear", managerOnly: true, find: "state" },
];

/** 띄어쓰기와 대소문자를 무시하고 견준다(‘물품제공’도 ‘물품 제공’을 찾게). */
export const squash = (s: string) => s.replace(/\s+/g, "").toLowerCase();

const has = (s: Screen, k: string) => squash(s.label.replace("›", "")).includes(k);

/** 이름은 맞지만 이 사람에게는 없는 화면(담당자가 찾은 ‘관리’ 등). 고객 이름으로 여기지 않게 한다. */
export function hiddenScreen(q: string, manager: boolean): Screen | undefined {
  const k = squash(q);
  return k ? SCREENS.find((s) => (manager ? s.staffOnly : s.managerOnly) && has(s, k)) : undefined;
}

export const canSee = (s: Screen, manager: boolean) => (manager ? !s.staffOnly : !s.managerOnly);

export function matchScreens(q: string, manager: boolean): Screen[] {
  const list = SCREENS.filter((s) => canSee(s, manager));
  const k = squash(q);
  if (!k) return list;
  return list.filter((s) => has(s, k));
}

/** 탭의 이름만(안쪽 탭이 있으면 그것). */
export const tabName = (s: Screen) => s.label.split(" › ").at(-1)!;

/** 띄어쓰기를 달리 적어도 맞게(‘방문일자’ = ‘방문 일자’). */
const loose = (name: string) => [...squash(name)].join("\\s*");
/** 바깥 탭까지 적은 이름도(‘기록 방문 일자’). 바깥 탭은 꼭 있어야 할 때만 읽는다: ‘상품 상품권’에서 찾을 말은 ‘권’이 아니라 ‘상품권’이다. */
const NAMES = SCREENS.map((s) => {
  const [tab, inner] = s.label.split(" › ").map(loose);
  return { s, full: inner ? `(?:${tab}\\s*›?\\s*)??${inner}` : tab!, any: inner ? `(?:${tab}(?:\\s*›?\\s*${inner})?|${inner})` : tab! };
});

export interface TabFind {
  screen: Screen;
  /** 탭 이름을 뺀, 그 탭에서 찾을 말. */
  q: string;
}

/**
 * ‘홍길동 방문일자’나 ‘방문 일자 홍길동’처럼 찾을 말에 붙은 탭. 탭 이름만 적은 것은 아니다.
 * 붙여 적은 ‘홍길동방문일자’도 읽되, 띄어 적은 탭 이름이 하나라도 있으면 그것만 본다(‘상품권 방문 일자’의 ‘상품’은 탭이 아니다).
 */
function tabFinds(q: string): TabFind[] {
  if (SCREENS.some((s) => has(s, squash(q)))) return [];
  const read = (gap: string) =>
    NAMES.filter(({ s }) => s.find).flatMap(({ s, full }) => {
      const rest = (new RegExp(`^${full}${gap}(.+)$`, "i").exec(q.trim()) ?? new RegExp(`^(.+?)${gap}${full}$`, "i").exec(q.trim()))?.[1]?.trim();
      return rest ? [{ screen: s, q: rest }] : [];
    });
  const spaced = read("\\s+");
  return spaced.length ? spaced : read("");
}

export const matchTabFinds = (q: string, manager: boolean) => tabFinds(q).filter((f) => canSee(f.screen, manager));

/**
 * 탭 이름이 섞인 말이면 그 탭(이 사람에게 없는 탭, 찾기 칸이 없는 탭까지). 고객 이름으로 여겨 등록을 권하지 않게 한다.
 * 찾기 칸이 없는 탭은 ‘오늘’처럼 사람 이름의 끝일 수도 있어 띄어 적었을 때만 본다.
 */
export function mixedScreen(q: string): Screen | undefined {
  return tabFinds(q)[0]?.screen ?? NAMES.find(({ any }) => new RegExp(`^${any}\\s+\\S|\\S\\s+${any}$`, "i").test(q.trim()))?.s;
}
