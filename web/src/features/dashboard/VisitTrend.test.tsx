import { render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { stubAnimate } from "../../test/motion";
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

describe("방문 추이 그래프", () => {
  it("화면을 열 때 한 번만 그려지고, 표로 봤다가 돌아올 때는 바로 보인다", async () => {
    const { played, restore } = stubAnimate();
    try {
      const { container, rerender } = render(<VisitTrend data={days(5)} table={false} />);
      const drawn = () => played.filter((p) => p.el.matches(".recharts-area-curve")).length;
      await waitFor(() => expect(drawn()).toBe(1), { timeout: 5000 });
      rerender(<VisitTrend data={days(5)} table />);
      rerender(<VisitTrend data={days(5)} table={false} />);
      const box = await waitFor(() => container.querySelector<HTMLElement>(".recharts-responsive-container")!.parentElement!);
      await waitFor(() => expect(box.querySelector(".recharts-area-curve")).not.toBeNull());
      await new Promise((ok) => setTimeout(ok, 100));
      expect(drawn()).toBe(1);
      expect(box.style.opacity).toBe("");
    } finally {
      restore();
    }
  });
});
