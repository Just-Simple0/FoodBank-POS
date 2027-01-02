import { useState } from "react";
import { useLocation, useNavigationType } from "react-router";

/** 전체 찾기가 탭으로 넘기는, 그 탭에서 찾을 말(#103). 찾는 말을 주소로 받지 않는 탭(기록, 관리)이 쓴다. */
export interface FindState {
  find: string;
}
const findOf = (state: unknown) => (state as Partial<FindState> | null)?.find;

/** 탭을 열 때 찾기 칸에 넣어 둘 말. 전체 찾기로 온 것이 아니면 빈 글자다. */
export const useFindText = () => findOf(useLocation().state) ?? "";

/**
 * 전체 찾기로 새로 올 때마다 달라지는 값. 탭의 key로 써서, 이미 그 탭을 보고 있었어도 거르기·정렬·쪽까지 처음 상태로 다시 연다.
 * 판을 닫거나 뒤로 가서 그 주소로 돌아온 것은 새로 온 것이 아니라 그대로 둔다.
 */
export function useFindKey(): string {
  const { key, state } = useLocation();
  const type = useNavigationType();
  const [at, setAt] = useState(key);
  const arrived = findOf(state) !== undefined && type !== "POP" && key !== at;
  if (arrived) setAt(key);
  return arrived ? key : at;
}
