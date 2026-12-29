import { z } from "zod";

/** PostgreSQL 글자열과 JSON에 넣을 수 없는 글자(NUL, 짝이 없는 서로게이트)는 받지 않는다(500 대신 400). */
export const text = () => z.string().refine((s) => !/[\0\p{Cs}]/u.test(s), "쓸 수 없는 글자가 있어요.");
