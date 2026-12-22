import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Button } from "./Button";

/** 자리를 차지하지 않는(absolute) 도는 표시인지. */
const spinner = () => document.querySelector(".animate-spin")!;

describe("처리 중인 단추는 폭이 그대로다", () => {
  it("아이콘이 있으면 같은 크기의 도는 표시로 바뀐다", () => {
    render(
      <Button icon="dl" keys={["Esc"]} pending>
        내보내기
      </Button>,
    );
    expect(document.querySelector("button svg")).toBeNull();
    // 아이콘 18px과 같은 크기.
    expect(spinner()).toHaveClass("size-4.5!");
    expect(screen.getByRole("button", { name: "내보내기" })).toHaveTextContent("Esc");
  });

  it("아이콘 없이 키 꼬리표가 있으면 꼬리표 자리에서 돈다", () => {
    render(
      <Button keys={["Ctrl", "Enter"]} pending>
        저장
      </Button>,
    );
    expect(spinner()).toHaveClass("absolute");
    expect(screen.getByText("Enter").parentElement).toHaveClass("invisible");
    expect(screen.getByRole("button", { name: "저장" })).not.toHaveClass("text-transparent!");
  });

  it("글자만 있으면 글자를 가리고 그 위에서 돌며, 이름은 남고 눌러도 아무 일이 없다", () => {
    const onClick = vi.fn();
    render(
      <Button pending onClick={onClick}>
        다시 불러오기
      </Button>,
    );
    const b = screen.getByRole("button", { name: "다시 불러오기" });
    expect(spinner()).toHaveClass("absolute");
    expect(b).toHaveClass("text-transparent!");
    b.click();
    expect(onClick).not.toHaveBeenCalled();
  });
});
