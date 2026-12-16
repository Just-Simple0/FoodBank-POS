import { describe, expect, it } from "vitest";
import { formatDateTime, todayKst } from "./format";

describe("한국 시간 표시", () => {
  it("PC 시간대와 상관없이 한국 시간으로 보인다(한국 자정 넘김)", () => {
    // UTC 15:30은 한국 다음 날 0:30
    const s = formatDateTime("2026-12-15T15:30:00Z");
    expect(s).toMatch(/2026\. 12\. 16\./);
    expect(s).toMatch(/00:30/);
    expect(todayKst(new Date("2026-12-15T15:30:00Z"))).toBe("2026-12-16");
  });
});
