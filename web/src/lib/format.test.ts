import { describe, expect, it } from "vitest";
import { formatDateTime, formatDay, todayKst } from "./format";

describe("한국 시간 표시", () => {
  it("PC 시간대와 상관없이 한국 시간으로 보인다(한국 자정 넘김)", () => {
    // UTC 15:30은 한국 다음 날 0:30
    const s = formatDateTime("2026-12-15T15:30:00Z");
    expect(s).toMatch(/2026\. 12\. 16\./);
    expect(s).toMatch(/00:30/);
    expect(todayKst(new Date("2026-12-15T15:30:00Z"))).toBe("2026-12-16");
  });

  it("날짜만 적을 때와 같은 모양이다: 월·일에 0을 붙이지 않고 시각은 24시간 두 자리", () => {
    expect(formatDateTime("2026-10-05T00:05:00Z")).toBe("2026. 10. 5. 09:05");
    expect(formatDateTime("2026-01-09T08:30:00Z")).toBe(`${formatDay("2026-01-09")} 17:30`);
    expect(formatDateTime("2026-12-31T15:00:00Z")).toBe("2027. 1. 1. 00:00");
    expect(formatDateTime(null)).toBe("-");
    expect(formatDateTime("아님")).toBe("-");
  });
});
