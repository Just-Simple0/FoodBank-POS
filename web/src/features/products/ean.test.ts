import { describe, expect, it } from "vitest";
import { eanBits, eanPath, isStoreBarcode } from "./ean";

describe("바코드 그림", () => {
  it("EAN-13 규칙대로 막대 95칸을 그린다", () => {
    // 널리 쓰는 예시 번호의 칸 배열(첫 숫자 4 → LGLLGG).
    expect(eanBits("4003994155486")).toBe(
      ["101", "0001101", "0100111", "0111101", "0001011", "0010111", "0011101", "01010", "1100110", "1001110", "1001110", "1011100", "1001000", "1010000", "101"].join(""),
    );
    expect(eanBits("2000000000015")).toHaveLength(95);
  });

  it("틀린 번호는 그리지 않고, 가장자리·가운데 막대만 길다", () => {
    expect(eanBits("2000000000016")).toBe("");
    const path = eanPath("4003994155486", 24, 28);
    expect(path.startsWith("M0 0h1v28h-1zM2 0h1v28h-1zM6 0h2v24h-2z")).toBe(true);
    expect(path.match(/v28/g)).toHaveLength(6);
  });

  it("2로 시작하는 맞는 번호만 가게용", () => {
    expect(isStoreBarcode("2000000000015")).toBe(true);
    expect(isStoreBarcode("2000000000016")).toBe(false);
    expect(isStoreBarcode("4003994155486")).toBe(false);
  });
});
