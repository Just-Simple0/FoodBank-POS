export interface NavItem {
  to: string;
  label: string;
  managerOnly?: boolean;
}

/** 왼쪽 메뉴. 순서는 하루 일의 흐름대로(지금 POS와 같은 순서). */
export const NAV: NavItem[] = [
  { to: "/", label: "대시보드" },
  { to: "/provision", label: "물품 제공" },
  { to: "/customers", label: "고객" },
  { to: "/products", label: "상품" },
  { to: "/statistics", label: "통계" },
  { to: "/admin", label: "관리", managerOnly: true },
];
