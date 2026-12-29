import { z } from "zod";
import { hasRrn } from "./customer-data.js";
import { text } from "./text.js";

/** 제공 기록과 창구 대기가 함께 쓰는 입력 한도와 비고 규칙. 창구에 담을 수 있는 것은 기록할 수 있는 것과 같아야 한다. */

/** 한 상품의 최대 수량. */
export const MAX_QTY = 999;
/** 한 제공의 최대 줄 수. */
export const MAX_LINES = 200;
/** 이번 제공 비고의 최대 글자 수(DB 검사 provisions_note_length와 같다). */
export const NOTE_MAX = 200;
/**
 * 이번 제공 비고(#33). 비워도 된다. 줄바꿈·제어 글자(유니코드 줄·문단 구분자 포함)는 빈칸으로 바꿔 한 줄로 둔다(엑셀·표에서 깨지지 않게).
 * 고객 비고처럼 주민등록번호는 받지 않는다.
 */
export const provisionNote = text()
  .pipe(z.string().transform((s) => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim()))
  .pipe(z.string().max(NOTE_MAX, `비고는 ${NOTE_MAX}자까지 적을 수 있어요.`))
  .refine((s) => !hasRrn(s), "주민등록번호는 적지 않아요.");
