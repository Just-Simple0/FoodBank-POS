import { randomInt } from "node:crypto";
import type { Queryable } from "./db.js";
import { HttpError } from "./errors.js";

/** 앞 12자리에 EAN-13 검사 숫자를 붙인다. */
export function withCheckDigit(first12: string): string {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
  return first12 + String((10 - (sum % 10)) % 10);
}

/** 가게 안에서만 쓰는 번호 하나: 2 + 무작위 11자리 + 검사 숫자. GS1이 20~29를 매장 안 전용으로 비워 두어 시중 상품과 겹치지 않는다. */
export function randomStoreBarcode(): string {
  return withCheckDigit("2" + String(randomInt(10 ** 11)).padStart(11, "0"));
}

const TRIES = 20;
/** 만들어 주고 아직 저장하지 않은 번호를 기억해 두는 수. */
const REMEMBER = 5000;

/**
 * 가게용 바코드를 만드는 함수를 만든다. 등록된 바코드와, 방금 다른 자리에 만들어 준 번호(아직 저장 전)와 겹치면 다시 고른다.
 * 번호는 저장해야 상품에 붙는다. 저장할 때의 겹침 검사(claimBarcode)는 따로 있어서, 여기 기억은 서버를 다시 켜면 비어도 된다.
 */
export function storeBarcodeMaker(pick: () => string = randomStoreBarcode) {
  const issued = new Set<string>();
  return async (db: Queryable): Promise<string> => {
    for (let i = 0; i < TRIES; i++) {
      const code = pick();
      if (issued.has(code)) continue;
      // DB에 묻는 사이 다른 요청이 같은 번호를 고르지 못하게 먼저 적어 둔다.
      issued.add(code);
      if (issued.size > REMEMBER) issued.delete(issued.values().next().value!);
      const { rowCount } = await db.query("SELECT 1 FROM products WHERE barcode = $1 LIMIT 1", [code]);
      if (!rowCount) return code;
    }
    throw new HttpError(503, "BARCODE_EXHAUSTED", "바코드를 만들지 못했어요. 잠시 뒤 다시 눌러 주세요.");
  };
}
