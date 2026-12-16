import { createColumnHelper } from "@tanstack/react-table";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { DataTable, pageWindow } from "./DataTable";

type Row = { id: number; name: string };
const col = createColumnHelper<Row>();
const columns = [col.accessor("id", { header: "번호", meta: { align: "right" } }), col.accessor("name", { header: "이름" })];
const rows: Row[] = Array.from({ length: 120 }, (_, i) => ({ id: i + 1, name: `고객${String(i + 1).padStart(3, "0")}` }));

function bodyRows() {
  const [, tbody] = screen.getAllByRole("rowgroup");
  return within(tbody!).getAllByRole("row");
}

describe("DataTable", () => {
  it("50행씩 보여 주고 전체 건수와 쪽 수를 표시한다", async () => {
    render(<DataTable label="표" columns={columns} data={rows} />);
    expect(bodyRows()).toHaveLength(50);
    expect(screen.getByText(/1 \/ 3쪽/)).toBeInTheDocument();
    expect(screen.getByText("120")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "3쪽" }));
    expect(bodyRows()).toHaveLength(20);
    expect(screen.getByRole("button", { name: "3쪽" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "다음" })).toBeDisabled();
  });

  it("머리를 누르면 ▲ 오름차순, 다시 누르면 ▼ 내림차순이고 첫 쪽으로 돌아간다", async () => {
    render(<DataTable label="표" columns={columns} data={rows} />);
    await userEvent.click(screen.getByRole("button", { name: "2쪽" }));
    const header = screen.getByRole("columnheader", { name: /번호/ });

    await userEvent.click(within(header).getByRole("button"));
    expect(header).toHaveAttribute("aria-sort", "ascending");
    expect(within(header).getByText("▲")).toBeInTheDocument();
    expect(screen.getByText(/1 \/ 3쪽/)).toBeInTheDocument();

    await userEvent.click(within(header).getByRole("button"));
    expect(header).toHaveAttribute("aria-sort", "descending");
    expect(within(bodyRows()[0]!).getByText("120")).toBeInTheDocument();
  });

  it("같은 목록을 다시 받아도 보던 쪽을 지키고, 줄면 마지막 쪽으로, 조건이 바뀌면 첫 쪽으로", async () => {
    const { rerender } = render(<DataTable label="표" columns={columns} data={rows} pageResetKey="a" />);
    await userEvent.click(screen.getByRole("button", { name: "3쪽" }));
    rerender(<DataTable label="표" columns={columns} data={[...rows]} pageResetKey="a" />);
    expect(screen.getByText(/3 \/ 3쪽/)).toBeInTheDocument();

    rerender(<DataTable label="표" columns={columns} data={rows.slice(0, 60)} pageResetKey="a" />);
    expect(await screen.findByText(/2 \/ 2쪽/)).toBeInTheDocument();
    expect(bodyRows()).toHaveLength(10);

    rerender(<DataTable label="표" columns={columns} data={rows.slice(0, 60)} pageResetKey="b" />);
    expect(screen.getByText(/1 \/ 2쪽/)).toBeInTheDocument();
  });

  it("빈 표와 불러오는 중", () => {
    const { rerender } = render(<DataTable label="표" columns={columns} data={[]} empty="고객이 없어요." />);
    expect(screen.getByText("고객이 없어요.")).toBeInTheDocument();
    expect(screen.getByText(/1 \/ 1쪽/)).toBeInTheDocument();
    rerender(<DataTable label="표" columns={columns} data={undefined} loading />);
    expect(screen.getByRole("table")).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByRole("navigation", { name: "쪽 이동" })).not.toBeInTheDocument();
  });

  it("쪽 번호는 처음·끝과 지금 쪽 앞뒤를 보여 준다", () => {
    expect(pageWindow(0, 3)).toEqual([0, 1, 2]);
    expect(pageWindow(0, 20)).toEqual([0, 1, 2, null, 19]);
    expect(pageWindow(10, 20)).toEqual([0, null, 8, 9, 10, 11, 12, null, 19]);
    expect(pageWindow(3, 20)).toEqual([0, 1, 2, 3, 4, 5, null, 19]);
    expect(pageWindow(19, 20)).toEqual([0, null, 17, 18, 19]);
  });
});
