import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { categoryColor } from "../lib/category";
import { PointBox, PointLegend, sumByCategory } from "./PointBox";

describe("점수 상자", () => {
  it("분류별로 모으고, 반 점이 이어져도 칸 수가 합계와 맞는다", () => {
    const parts = sumByCategory([
      { category: "면류", price: 0.5, quantity: 3 },
      { category: "음료", price: 0.5, quantity: 1 },
      { category: "면류", price: 1, quantity: 1 },
      { category: "나눔", price: 0, quantity: 2 },
    ]);
    expect(parts).toEqual([
      { category: "면류", points: 2.5 },
      { category: "음료", points: 0.5 },
    ]);
    const { container } = render(<PointBox parts={parts} />);
    expect(screen.getByRole("img", { name: "점수 3점, 한도 30점" })).toBeInTheDocument();
    expect(container.querySelectorAll("i")).toHaveLength(30);
  });

  it("한도를 넘으면 칸을 더 붙이고 넘은 만큼 읽어 준다", () => {
    const { container } = render(<PointBox parts={[{ category: "곡물", points: 31.5 }]} original={28} />);
    expect(screen.getByRole("img", { name: "점수 31.5점, 한도 30점에서 1.5점 넘음, 원래 28점" })).toBeInTheDocument();
    expect(container.querySelectorAll("i")).toHaveLength(32);
  });

  it("점수가 빠지면 칸은 바로 빈 것으로 세고, 색은 제자리에서 흐려지며 사라진다", () => {
    const { container, rerender } = render(<PointBox parts={[{ category: "곡물", points: 2 }]} />);
    const color = () => container.querySelectorAll<HTMLElement>("i > span")[1]!;
    const was = color().style.background;
    expect(color()).not.toHaveClass("opacity-0");
    rerender(<PointBox parts={[{ category: "곡물", points: 1 }]} />);
    expect(screen.getByRole("img", { name: "점수 1점, 한도 30점" })).toBeInTheDocument();
    expect(color()).toHaveClass("opacity-0");
    expect(color().style.background).toBe(was);
  });

  it("분류 한도를 넘긴 점수에만 빗금을 긋고, 범례에 몇 개 넘었는지 붙인다", () => {
    const parts = [{ category: "음료", points: 4.5, over: { points: 1.5, count: 1 } }];
    const { container } = render(
      <>
        <PointBox parts={parts} />
        <PointLegend parts={parts} />
      </>,
    );
    const hatched = [...container.querySelectorAll<HTMLElement>('[data-hatch="over"]')];
    expect(hatched.map((h) => h.style.width)).toEqual(["100%", "50%"]);
    expect(screen.getByText("음료 4.5점 · 1개 넘음")).toBeInTheDocument();
  });

  it("교환: 원래보다 늘어난 만큼은 빗금, 모자란 칸은 점선", () => {
    const { container, rerender } = render(<PointBox parts={[{ category: "곡물", points: 16 }]} original={13} />);
    expect(container.querySelectorAll('[data-hatch="added"]')).toHaveLength(3);
    expect(container.querySelectorAll("[data-lost]")).toHaveLength(0);
    rerender(<PointBox parts={[{ category: "곡물", points: 10 }]} original={13} />);
    expect(container.querySelectorAll('[data-hatch="added"]')).toHaveLength(0);
    expect(container.querySelectorAll("[data-lost]")).toHaveLength(3);
  });

  it("교환: 분류마다 더 담은 점수를 주면 맨 뒤가 아니라 그 분류의 칸에 빗금을 긋는다", () => {
    const parts = [
      { category: "음료", points: 4, added: 2 },
      { category: "간식", points: 3, added: 0 },
    ];
    const { container } = render(<PointBox parts={parts} original={5} />);
    const cells = [...container.querySelectorAll("i")];
    expect(cells.flatMap((c, i) => (c.querySelector('[data-hatch="added"]') ? [i] : []))).toEqual([2, 3]);
  });

  it("넘은 반 점은 반 칸만 긋고, 아주 큰 점수여도 칸은 한 줄만 더 그린다", () => {
    const half = render(<PointBox parts={[{ category: "곡물", points: 30.5 }]} />).container;
    expect(half.querySelectorAll("i")).toHaveLength(31);
    expect(half.querySelectorAll("i")[30]!.style.background).toContain("transparent 50%");
    const huge = render(<PointBox parts={[{ category: "곡물", points: 998_500.5 }]} label="큰 점수" />).container;
    expect(huge.querySelectorAll("i")).toHaveLength(40);
    expect(screen.getByRole("img", { name: /큰 점수 998,?500\.5점/ })).toBeInTheDocument();
  });

  it("분류 색은 같은 이름이면 늘 같다", () => {
    expect(categoryColor("면류")).toBe("var(--cat-noodle)");
    expect(categoryColor("기타 물품")).toBe(categoryColor("기타 물품"));
    expect(categoryColor(" ")).toBe("var(--cat-none)");
  });
});
