import type { IconName } from "../components/Icon";

interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  managerOnly?: boolean;
}

/** 왼쪽 옆 줄 메뉴(4판). 순서는 하루 일의 흐름대로. 첫 화면 이름은 '오늘'(대시보드라고 부르지 않는다). */
export const NAV: NavItem[] = [
  { to: "/", label: "오늘", icon: "home" },
  { to: "/provision", label: "창구", icon: "scan" },
  { to: "/customers", label: "고객", icon: "user" },
  { to: "/products", label: "상품", icon: "box" },
  { to: "/statistics", label: "기록", icon: "chart" },
  { to: "/admin", label: "관리", icon: "gear", managerOnly: true },
];
