import type { IconName } from "../components/Icon";

/** 전체 찾기에서 갈 수 있는 화면(탭 › 안쪽 탭). 안쪽 탭은 각 화면이 주소의 ?tab=으로 고른다. */
export interface Screen {
  /** 화면에 보이는 이름. 안쪽 탭이 있으면 "탭 › 안쪽 탭". */
  label: string;
  to: string;
  icon: IconName;
  managerOnly?: boolean;
}

export const SCREENS: Screen[] = [
  { label: "오늘", to: "/", icon: "home" },
  { label: "창구 › 물품 제공", to: "/provision", icon: "scan" },
  { label: "창구 › 물품 교환", to: "/provision?tab=exchange", icon: "scan" },
  { label: "고객", to: "/customers", icon: "user" },
  { label: "상품 › 상품", to: "/products", icon: "box" },
  { label: "상품 › 분류 정책", to: "/products?tab=policies", icon: "box" },
  { label: "기록 › 물품 제공 내역", to: "/statistics", icon: "chart" },
  { label: "기록 › 이용자별 방문 일자", to: "/statistics?tab=visits", icon: "chart" },
  { label: "기록 › 생명사랑 제공 현황", to: "/statistics?tab=lifelove", icon: "chart" },
  { label: "내 정보", to: "/me", icon: "user" },
  { label: "관리 › 사용자 관리", to: "/admin", icon: "gear", managerOnly: true },
  { label: "관리 › 승인 요청", to: "/admin?tab=approvals", icon: "gear", managerOnly: true },
  { label: "관리 › 알림", to: "/admin?tab=notifications", icon: "gear", managerOnly: true },
  { label: "관리 › 데이터 관리", to: "/admin?tab=data", icon: "gear", managerOnly: true },
];

/** 띄어쓰기와 대소문자를 무시하고 견준다(‘물품제공’도 ‘물품 제공’을 찾게). */
export const squash = (s: string) => s.replace(/\s+/g, "").toLowerCase();

export function matchScreens(q: string, manager: boolean): Screen[] {
  const list = SCREENS.filter((s) => manager || !s.managerOnly);
  const k = squash(q);
  if (!k) return list;
  return list.filter((s) => squash(s.label.replace("›", "")).includes(k));
}
