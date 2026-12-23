import { describe, expect, it } from "vitest";
import { validateProduct } from "./validate";

const at = (price: string) => validateProduct({ name: "콩나물", category: "", price, barcode: "2000000000015" });

describe("상품 점수 칸", () => {
  it("숫자와 소수점으로만 적은 것을 받는다", () => {
    for (const [raw, n] of [["0", 0], ["1.5", 1.5], [" 2.0 ", 2], [".5", 0.5], ["999.5", 999.5]] as const) expect(at(raw).input?.price, raw).toBe(n);
  });

  it("숫자가 아니면 숫자로 적어 달라고 하고, 컴퓨터식 수(1e2, 0x10)도 받지 않는다", () => {
    for (const raw of ["가나", "1e2", "0x10", "0b1", "1,000", "１", "+1", "Infinity", "."]) expect(at(raw).errors.price, raw).toBe("점수는 숫자로 적어 주세요(예: 1.5).");
  });

  it("범위와 단위는 따로 알린다", () => {
    expect(at("-1").errors.price).toBe("점수는 0부터 999.5까지예요.");
    expect(at("1000").errors.price).toBe("점수는 0부터 999.5까지예요.");
    expect(at("4.3").errors.price).toBe("0.5점 단위로 적어 주세요.");
    expect(at(" ").errors.price).toBe("점수를 적어 주세요.");
  });
});
