import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { VisitTrend } from "./VisitTrend";

const days = (n: number) => Array.from({ length: n }, (_, i) => ({ day: `2026-12-${String(i + 1).padStart(2, "0")}`, visitors: i }));

describe("방문 추이 표", () => {
  // 모두 지어낸 가짜 데이터.
  it.each([
    [10, "5"],
    [7, "4"],
    [3, "3"],
  ])("%i일이면 좁을 때 한 줄에 %s칸씩 고르게 꺾인다", (n, half) => {
    render(<VisitTrend data={days(n)} table />);
    const table = screen.getByRole("table", { name: "최근 영업일 방문 인원" });
    expect(within(table).getAllByRole("row")).toHaveLength(n);
    const body = within(table).getByRole("rowgroup");
    expect(body.style.getPropertyValue("--half")).toBe(half);
    expect(body.style.getPropertyValue("--all")).toBe(String(n));
  });
});
