import { z } from "zod";

/**
 * 길이가 min에서 max까지인 배열. zod의 .max()는 길이를 넘겨도 줄을 끝까지 검사하고 오류를 줄마다 모으므로,
 * 길이를 먼저 보고 틀리면 안은 보지 않는다. 요청의 배열은 모두 이것으로 받는다.
 */
export const list = <T extends z.ZodTypeAny>(item: T, min: number, max: number) =>
  z.custom<unknown[]>((v) => Array.isArray(v) && v.length >= min && v.length <= max, `${min}개에서 ${max}개까지 보낼 수 있어요.`).pipe(z.array(item));

/** DB의 번호. JS와 PostgreSQL(bigint)이 모두 정확히 다루는 정수까지만 받는다. */
export const rowId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
/** 주소에 글자로 온 번호. */
export const rowIdText = z.coerce.number().pipe(rowId);
export const idParam = z.object({ id: rowIdText });
