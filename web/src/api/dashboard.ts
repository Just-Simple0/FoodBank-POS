import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./client";

/** 늘 보이는 여섯 카드와 오늘 설정에서 켜는 카드(#49). 순서는 처음 자리. */
export const TODAY_CARDS = ["visit", "give", "req", "recent", "exp", "noti"] as const;
export const TODAY_EXTRAS = ["month", "idle", "life"] as const;
export type TodayCard = (typeof TODAY_CARDS)[number];
export type TodayExtra = (typeof TODAY_EXTRAS)[number];

export interface TodaySettings {
  order: TodayCard[];
  /** 켠 더 볼 카드, 보이는 순서대로. */
  extras: TodayExtra[];
}

/** 요청의 대상: 이름(없으면 null), 지금 볼 수 없는 고객인지, 엑셀 올리기면 줄 수. */
export interface RequestTarget {
  target: string | null;
  targetHidden: boolean;
  rowCount: number | null;
}

export interface PendingRequest extends RequestTarget {
  id: number;
  type: string;
  requestedAt: string;
  /** 책임자에게만. */
  requestedBy?: string;
  /** 함께 보낸 고객 등록을 한 줄로 묶었을 때 나머지 사람 수. */
  more: number;
}

export interface ManagerNotice {
  id: number;
  kind: string;
  detail: Record<string, unknown>;
  createdAt: string;
  /** 알림에 적힌 계정의 이름. */
  who: string | null;
}

/** 매일 자동 백업의 시각과 마지막 결과(#106). 오늘 화면의 알림 카드와 데이터 관리가 함께 쓴다. */
export interface AutoBackup {
  /** 매일 백업하는 시각 "HH:MM"(한국 시간). 이 서버에 자동 백업을 설정하지 않았으면 null. */
  at: string | null;
  /** missed: 예정 시각이 지났는데 하지 못했다(메인 PC가 꺼져 있었거나 자동 백업이 멈춘 것). */
  state: "off" | "none" | "running" | "ok" | "failed" | "missed";
  /** 마지막으로 된 것. */
  last: { at: string; size: number | null } | null;
  /** failed일 때. */
  fail: { at: string; reason: string | null } | null;
  /** missed일 때 놓친 예정 시각. */
  missed: string | null;
}

/** 오늘 화면. 가짜 데이터로만 시험한다. */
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
  /** 내 카드 자리와 켠 카드. */
  settings: TodaySettings;
  /** 켠 더 볼 카드의 숫자. */
  extras: {
    month?: { month: string; visitors: number; supportCustomers: number };
    idle?: { count: number; names: string[] };
    life?: { quarter: string; customers: number };
  };
  /** 기다리는 요청 수와 가장 오래 기다린 세 줄. 책임자는 모두, 담당자는 자기 것만. */
  requests: { count: number; oldest: PendingRequest[] };
  /** 책임자에게만: 확인 안 한 알림과 마지막 자동 백업. */
  notices?: { count: number; recent: ManagerNotice[] };
  autoBackup?: AutoBackup;
}

const dashboardKey = ["dashboard"] as const;
const dashboardQuery = { queryKey: dashboardKey, queryFn: () => api.get<Dashboard>("/api/dashboard"), staleTime: 0 };
/** 요청·알림 수가 옆 줄의 알림 수와 어긋나지 않게 같은 간격으로 다시 읽는다. */
const REFRESH_MS = 60_000;

/**
 * 제공·상품 수정·통계 삭제 뒤 첫 화면으로 돌아오면 바로 새 숫자를 받도록 열 때마다 다시 읽는다
 * (그 화면들이 이 캐시를 따로 비우지 않아도 된다).
 */
export function useDashboard() {
  return useQuery({ ...dashboardQuery, refetchInterval: REFRESH_MS });
}

/** 받아 둔 오늘 화면에 켜 둔 더 볼 카드의 수. 새로 묻지 않는다(스켈레톤이 실제 배치와 같게). */
export function useTodayExtraCount(): number {
  return useQuery({ ...dashboardQuery, enabled: false, select: (d) => d.settings.extras.length }).data ?? 0;
}

// ── 내 요청의 승인·거부 소식(#47) ──

export interface MyNotice extends RequestTarget {
  id: number;
  approvalId: number;
  result: "approved" | "rejected";
  type: string;
  /** 거부 사유가 있는지. */
  hasNote: boolean;
  createdAt: string;
}

/** 내 요청 가운데 결과를 아직 열어 보지 않은 수와 최근 두 건. 내 정보에서 요청을 열면 ["me", "notifications"]를 무효화한다. */
export function useMyNotices() {
  return useQuery({
    queryKey: ["me", "notifications", "recent"],
    queryFn: () => api.get<{ count: number; recent: MyNotice[] }>("/api/me/notifications"),
    staleTime: 0,
    refetchInterval: REFRESH_MS,
  });
}

// ── 오늘 설정(#49) ──

/** 준 것만 저장한다. 잇따라 옮겨도 보낸 순서대로 저장되게 한 줄로 세운다. */
export function useSaveToday() {
  const qc = useQueryClient();
  return useMutation({
    scope: { id: "today-settings" },
    mutationFn: (patch: Partial<TodaySettings>) => api.put<{ settings: TodaySettings }>("/api/me/today", patch).then((r) => r.settings),
    onSuccess: (settings) => {
      qc.setQueryData<Dashboard>(dashboardKey, (d) => d && { ...d, settings });
    },
    // 새로 켠 카드의 숫자를 받는다. 다음 저장이 이것을 기다리지 않게 결과는 돌려주지 않는다.
    onSettled: () => void qc.invalidateQueries({ queryKey: dashboardKey }),
  });
}
