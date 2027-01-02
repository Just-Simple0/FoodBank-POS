import { createContext, useContext, useState } from "react";
import { useLocation } from "react-router";

/** 전체 찾기가 탭으로 넘기는, 그 탭에서 찾을 말(#103). 찾는 말을 주소로 받지 않는 탭(기록, 관리)이 쓴다. */
export interface FindState {
  find: string;
}

interface Visit {
  tab: string;
  /** 탭의 key로 쓴다. 바뀌면 거르기·정렬·쪽까지 처음 상태로 다시 연다. */
  id: string;
  /** 찾기 칸에 넣어 둘 말. 전체 찾기로 온 것이 아니면 빈 글자다. */
  text: string;
}

/**
 * 지금 주소가 어느 찾기에 딸린 것인지. 전체 찾기로 새로 오면 이미 그 탭을 보고 있었어도 새로 연다.
 * 판을 여닫은 것은 보던 찾기에 딸리고, 뒤로 가서 앞서 찾던 곳으로 돌아오면 그때 들고 온 말로 다시 연다. 다른 탭으로 옮기면 비운다.
 */
export function useFindVisit(tab: string): Visit {
  const { key, state } = useLocation();
  const find = (state as Partial<FindState> | null)?.find;
  /** 지나온 방문 기록(location.key)마다 딸린 찾기. */
  const [seen, setSeen] = useState<ReadonlyMap<string, Visit>>(new Map());
  const [now, setNow] = useState<Visit>({ tab, id: key, text: find ?? "" });
  const at = seen.get(key) ?? (now.id === key || (find === undefined && now.tab === tab) ? now : { tab, id: key, text: find ?? "" });
  if (!seen.has(key)) setSeen(new Map(seen).set(key, at));
  if (at !== now) setNow(at);
  return at;
}

/** 탭에 넘겨 줄, 들고 온 말. */
export const FindText = createContext("");
export const useFindText = () => useContext(FindText);
