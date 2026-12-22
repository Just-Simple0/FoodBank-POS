import { ApiError } from "../../api/client";
import { formatCount } from "../../lib/format";

/** 담당자 요청을 보낸 뒤 알림(고치기·지우기·생명사랑 지우기 공통). */
export const REQUESTED = "승인 요청을 보냈어요. 책임자가 승인하면 반영돼요.";

/** 서버가 까닭을 말해 준 오류(입력, 겹침, 연결 끊김)는 그대로, 까닭 모를 서버 오류는 이 화면의 문구로 바꾼다. */
export function withFallback(err: unknown, fallback: string): unknown {
  return err instanceof ApiError && err.status < 500 ? err : new ApiError(500, "FAILED", fallback);
}

export const EXPORT_FAILED = "엑셀 파일을 만들지 못했어요. 잠시 뒤 다시 눌러 주세요.";
export const DELETE_FAILED = "지우지 못했어요. 잠시 뒤 다시 눌러 주세요.";

/** 소수 한 자리까지의 점수: 6점, 1.5점. */
export const points = (n: number) => `${formatCount(Math.round(n * 10) / 10)}점`;
