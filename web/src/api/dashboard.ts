import { useQuery } from "@tanstack/react-query";
import { api } from "./client";

/** 대시보드(8단계). 가짜 데이터로만 시험한다. */
export interface Dashboard {
  /** 기준일(오늘 또는 바로 앞 영업일)과 그 앞 영업일, 'YYYY-MM-DD'(한국 시간). */
  refDay: string;
  prevDay: string;
  /** 공휴일을 받지 못해 주말·근로자의 날만 뺐을 때. */
  holidaysUnknown: boolean;
  /** 최근 10영업일의 날마다 방문 인원, 오래된 날부터. 마지막이 기준일. */
  visits: { day: string; visitors: number }[];
  visitors: number;
  prevVisitors: number;
  items: number;
  prevItems: number;
  /** 기준일에 많이 나간 품목(이름별) 3개까지. */
  topItems: { name: string; qty: number }[];
  /** 최근에 추가·수정된 상품 6개까지. */
  recentProducts: { id: number; name: string; updatedAt: string }[];
}

export const dashboardKey = ["dashboard"] as const;

/**
 * 제공·상품 수정·통계 삭제 뒤 첫 화면으로 돌아오면 바로 새 숫자를 받도록 열 때마다 다시 읽는다
 * (그 화면들이 대시보드 캐시를 따로 비우지 않아도 된다).
 */
export function useDashboard() {
  return useQuery({ queryKey: dashboardKey, queryFn: () => api.get<Dashboard>("/api/dashboard"), staleTime: 0 });
}
