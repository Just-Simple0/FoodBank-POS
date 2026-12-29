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
}

export const SCREENS: Screen[] = [
  { label: "오늘", to: "/", icon: "home" },
  { label: "창구 › 물품 제공", to: "/provision", icon: "scan" },
  { label: "창구 › 물품 교환", to: "/provision?tab=exchange", icon: "scan" },
  { label: "고객", to: "/customers", icon: "user" },
  { label: "상품 › 상품", to: "/products", icon: "box" },
  { label: "상품 › 분류 정책", to: "/products?tab=policies", icon: "box" },
  { label: "기록 › 제공 내역", to: "/records", icon: "chart" },
  { label: "기록 › 방문 일자", to: "/records/visits", icon: "chart" },
  { label: "기록 › 생명사랑", to: "/records/life", icon: "chart" },
  { label: "내 정보 › 내 요청", to: "/me/requests", icon: "user", staffOnly: true },
  { label: "내 정보 › 계정", to: "/me", icon: "user" },
  { label: "관리 › 승인 요청", to: "/admin", icon: "gear", managerOnly: true },
  { label: "관리 › 직원", to: "/admin/users", icon: "gear", managerOnly: true },
  { label: "관리 › PC", to: "/admin/devices", icon: "gear", managerOnly: true },
  { label: "관리 › 알림", to: "/admin/alerts", icon: "gear", managerOnly: true },
  { label: "관리 › 데이터 관리", to: "/admin/data", icon: "gear", managerOnly: true },
  { label: "관리 › 감사 기록", to: "/admin/audit", icon: "gear", managerOnly: true },
];

/** 띄어쓰기와 대소문자를 무시하고 견준다(‘물품제공’도 ‘물품 제공’을 찾게). */
export const squash = (s: string) => s.replace(/\s+/g, "").toLowerCase();

const has = (s: Screen, k: string) => squash(s.label.replace("›", "")).includes(k);

/** 이름은 맞지만 이 사람에게는 없는 화면(담당자가 찾은 ‘관리’ 등). 고객 이름으로 여기지 않게 한다. */
export function hiddenScreen(q: string, manager: boolean): Screen | undefined {
  const k = squash(q);
  return k ? SCREENS.find((s) => (manager ? s.staffOnly : s.managerOnly) && has(s, k)) : undefined;
}

export function matchScreens(q: string, manager: boolean): Screen[] {
  const list = SCREENS.filter((s) => (manager ? !s.staffOnly : !s.managerOnly));
  const k = squash(q);
  if (!k) return list;
  return list.filter((s) => has(s, k));
}
