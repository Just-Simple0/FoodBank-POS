import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import TrendChart, { TrendTip } from "./TrendChart";

// 모두 지어낸 가짜 데이터.
describe("방문 추이 그래프", () => {
  it("마우스를 올린 날의 날짜와 인원을 보여 준다", () => {
    render(<TrendTip active payload={[{ payload: { day: "2026-12-16", visitors: 1234 } }]} />);
    expect(screen.getByText("12월 16일 (수)")).toBeInTheDocument();
    expect(screen.getByText("1,234명")).toBeInTheDocument();
  });

  it("마우스가 없으면 아무것도 보이지 않는다", () => {
    const { container } = render(<TrendTip active={false} payload={[{ payload: { day: "2026-12-16", visitors: 3 } }]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("그림은 화면 읽기 프로그램에서 숨기고 Tab 순서에도 넣지 않는다(숫자는 표로 준다)", () => {
    const data = [
      { day: "2026-12-15", visitors: 1 },
      { day: "2026-12-16", visitors: 3 },
    ];
    const { container } = render(<TrendChart data={data} drawn={{ current: false }} />);
    expect(container.firstElementChild).toHaveAttribute("aria-hidden", "true");
    expect(container.querySelector("svg")).not.toBeNull();
    // 툴팁 상자의 tabindex=-1은 Tab 순서에 들지 않는다.
    expect(container.querySelector('[tabindex]:not([tabindex^="-"])')).toBeNull();
  });
});
