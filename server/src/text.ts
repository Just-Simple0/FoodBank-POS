import { z } from "zod";

/** PostgreSQL 글자열에 넣을 수 없는 NUL 글자는 받지 않는다(500 대신 400). */
export const text = () => z.string().refine((s) => !s.includes("\0"), "쓸 수 없는 글자가 있어요.");
