import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { createColumnHelper } from "@tanstack/react-table";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DUR } from "../lib/motion";
import { markSaved, useKeepSaved } from "../lib/savedRows";
import { stubAnimate, stubReducedMotion } from "../test/motion";
import { DataTable, pageWindow } from "./DataTable";

type Row = { id: number; name: string };
const col = createColumnHelper<Row>();
const columns = [col.accessor("id", { header: "번호", meta: { align: "right" } }), col.accessor("name", { header: "이름" })];
const rows: Row[] = Array.from({ length: 120 }, (_, i) => ({ id: i + 1, name: `고객${String(i + 1).padStart(3, "0")}` }));

function bodyRows() {
  const [, tbody] = screen.getAllByRole("rowgroup");
  return within(tbody!).getAllByRole("row");
}

const current = () => screen.getByRole("navigation", { name: "쪽 이동" }).querySelector('[aria-current="page"]');

describe("DataTable", () => {
  it("50행씩 보여 주고 전체 건수와 지금 보이는 범위, 쪽 수를 표시한다", async () => {
    render(<DataTable label="표" columns={columns} data={rows} />);
    expect(bodyRows()).toHaveLength(50);
    const nav = screen.getByRole("navigation", { name: "쪽 이동" });
    expect(nav).toHaveTextContent("모두 120건 중 1–50 · 한 쪽에 50건");
    expect(nav).toHaveTextContent("3쪽");
    expect(screen.getByText("120")).toBeInTheDocument();
    expect(current()).toHaveAccessibleName("1쪽");
    expect(screen.getByRole("button", { name: "맨 처음" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "이전 쪽" })).toBeDisabled();

    await userEvent.click(screen.getByRole("button", { name: "3쪽" }));
    expect(bodyRows()).toHaveLength(20);
    expect(screen.getByRole("button", { name: "3쪽" })).toHaveAttribute("aria-current", "page");
    expect(nav).toHaveTextContent("101–120");
    expect(screen.getByRole("button", { name: "다음 쪽" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "맨 끝" })).toBeDisabled();

    await userEvent.click(screen.getByRole("button", { name: "맨 처음" }));
    expect(current()).toHaveAccessibleName("1쪽");
  });

  it("머리를 누르면 ▲ 오름차순, 다시 누르면 ▼ 내림차순이고 그 둘만 오간다. 첫 쪽으로 돌아간다", async () => {
    render(<DataTable label="표" columns={columns} data={rows} />);
    await userEvent.click(screen.getByRole("button", { name: "2쪽" }));
    const header = screen.getByRole("columnheader", { name: /번호/ });

    await userEvent.click(within(header).getByRole("button"));
    expect(header).toHaveAttribute("aria-sort", "ascending");
    expect(within(header).getByText("▲")).toBeInTheDocument();
    expect(current()).toHaveAccessibleName("1쪽");

    await userEvent.click(within(header).getByRole("button"));
    expect(header).toHaveAttribute("aria-sort", "descending");
    expect(within(bodyRows()[0]!).getByText("120")).toBeInTheDocument();

    await userEvent.click(within(header).getByRole("button"));
    expect(header).toHaveAttribute("aria-sort", "ascending");
  });

  it("같은 목록을 다시 받아도 보던 쪽을 지키고, 줄면 마지막 쪽으로, 조건이 바뀌면 첫 쪽으로", async () => {
    const { rerender } = render(<DataTable label="표" columns={columns} data={rows} pageResetKey="a" />);
    await userEvent.click(screen.getByRole("button", { name: "3쪽" }));
    rerender(<DataTable label="표" columns={columns} data={[...rows]} pageResetKey="a" />);
    expect(current()).toHaveAccessibleName("3쪽");

    rerender(<DataTable label="표" columns={columns} data={rows.slice(0, 60)} pageResetKey="a" />);
    await waitFor(() => expect(current()).toHaveAccessibleName("2쪽"));
    expect(bodyRows()).toHaveLength(10);

    rerender(<DataTable label="표" columns={columns} data={rows.slice(0, 60)} pageResetKey="b" />);
    expect(current()).toHaveAccessibleName("1쪽");
  });

  it("빈 표는 빈 상태 조각을, 불러오는 중에는 빈 줄 자리를 보여 준다", () => {
    const { rerender } = render(<DataTable label="표" columns={columns} data={[]} empty="고객이 없어요." />);
    expect(screen.getByText("고객이 없어요.")).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "쪽 이동" })).toHaveTextContent("모두 0건");
    expect(screen.queryByRole("button", { name: "1쪽" })).not.toBeInTheDocument();
    rerender(<DataTable label="표" columns={columns} data={undefined} loading />);
    expect(screen.getByRole("table")).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByRole("navigation", { name: "쪽 이동" })).not.toBeInTheDocument();
  });

  it("쪽 번호는 지금 쪽을 가운데 둔 다섯 개까지", () => {
    expect(pageWindow(0, 3)).toEqual([0, 1, 2]);
    expect(pageWindow(0, 20)).toEqual([0, 1, 2, 3, 4]);
    expect(pageWindow(10, 20)).toEqual([8, 9, 10, 11, 12]);
    expect(pageWindow(1, 20)).toEqual([0, 1, 2, 3, 4]);
    expect(pageWindow(19, 20)).toEqual([15, 16, 17, 18, 19]);
  });

  it("고른 줄은 aria-selected로 알린다", () => {
    render(<DataTable label="표" columns={columns} data={rows.slice(0, 3)} isSelected={(r) => r.id === 2} />);
    const [first, second] = bodyRows();
    expect(first).toHaveAttribute("aria-selected", "false");
    expect(second).toHaveAttribute("aria-selected", "true");
  });
});

it("칸 정의를 새로 만들어도 칸 안의 초점을 잃지 않는다", () => {
  const table = () => <DataTable label="표" columns={[{ id: "c", header: () => <button>모두</button>, cell: () => <button>고르기</button> }]} data={[{ id: 1 }]} />;
  const { rerender } = render(table());
  for (const name of ["모두", "고르기"]) {
    const button = screen.getByRole("button", { name });
    button.focus();
    rerender(table());
    expect(button).toHaveFocus();
  }
});

describe("줄 옮기고 열기", () => {
  it("↑↓·Home·End로 줄을 옮기고 Enter나 누르기로 연다. Tab으로는 한 줄에만 들어온다", async () => {
    const user = userEvent.setup();
    const onOpenRow = vi.fn();
    const focusRows = { current: null as (() => void) | null };
    render(<DataTable label="표" columns={[{ id: "n", accessorKey: "n", header: "이름" }]} data={[{ n: "가" }, { n: "나" }, { n: "다" }]} getRowId={(r) => r.n} onOpenRow={onOpenRow} focusRowsRef={focusRows} />);
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows.map((r) => r.tabIndex)).toEqual([0, -1, -1]);
    act(() => focusRows.current?.());
    expect(rows[0]).toHaveFocus();
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
    expect(rows[2]).toHaveFocus();
    await user.keyboard("{Home}{Enter}");
    expect(onOpenRow).toHaveBeenLastCalledWith({ n: "가" });
    await user.click(screen.getByText("나"));
    expect(onOpenRow).toHaveBeenLastCalledWith({ n: "나" });
  });

  it("열 것이 없어도 ↑↓로 줄을 고르고, 줄의 키를 먼저 받을 수 있다. 줄 id로도 초점을 옮긴다", async () => {
    const user = userEvent.setup();
    const onRowKey = vi.fn((e: { key: string; preventDefault: () => void }) => e.key === "Delete" && e.preventDefault());
    const focus: { current: ((id?: string) => boolean | void) | null } = { current: null };
    render(<DataTable label="표" columns={columns} data={rows.slice(0, 3)} getRowId={(r) => String(r.id)} rowNav onRowKey={onRowKey} focusRowsRef={focus} rowClass={(r) => (r.id === 2 ? "mark" : undefined)} />);
    act(() => void focus.current!());
    await user.keyboard("{ArrowDown}{Delete}{Enter}");
    const second = screen.getByRole("row", { name: /고객002/ });
    expect(second).toHaveFocus();
    expect(second).toHaveClass("mark");
    expect(second).toHaveAttribute("data-active");
    expect(onRowKey).toHaveBeenLastCalledWith(expect.objectContaining({ key: "Enter" }), rows[1]);
    let found: boolean | void = undefined;
    act(() => void (found = focus.current!("3")));
    expect(found).toBe(true);
    expect(screen.getByRole("row", { name: /고객003/ })).toHaveFocus();
    expect(focus.current!("없는 줄")).toBe(false);
  });

  it("줄 단추는 마우스와 키보드 가운데 마지막에 쓴 쪽의 한 줄에만 보이게 적어 둔다(#111)", async () => {
    const user = userEvent.setup();
    const focus: { current: ((id?: string) => boolean | void) | null } = { current: null };
    render(<DataTable label="표" columns={columns} data={rows.slice(0, 3)} getRowId={(r) => String(r.id)} rowNav focusRowsRef={focus} footExtra={<button type="button">밖</button>} />);
    const [first, second, third] = bodyRows();
    const body = first!.parentElement!;
    // 쓴 적이 없거나 마우스면 올라간 줄에
    expect(body).not.toHaveAttribute("data-by-key");
    await user.click(second!);
    expect(second).toHaveFocus();
    expect(body).not.toHaveAttribute("data-by-key");
    await user.keyboard("{ArrowDown}");
    expect(third).toHaveFocus();
    expect(body).toHaveAttribute("data-by-key");
    // 표가 넘어가 멈춘 마우스 밑의 줄이 바뀐 것(움직인 거리 0)은 마우스를 쓴 것이 아니다
    const move = (by: number) => {
      const e = new MouseEvent("mousemove", { bubbles: true });
      Object.defineProperties(e, { movementX: { value: by }, movementY: { value: 0 } });
      fireEvent(first!, e);
    };
    move(0);
    expect(body).toHaveAttribute("data-by-key");
    move(3);
    expect(body).not.toHaveAttribute("data-by-key");
    // 표 밖에서 키보드로 들어온 것(찾기 칸의 ↓, 닫은 창)도 키보드다
    await user.click(screen.getByRole("button", { name: "밖" }));
    await user.keyboard("{ArrowDown}");
    act(() => void focus.current!());
    expect(body).toHaveAttribute("data-by-key");
    await user.pointer({ target: second!, keys: "[MouseLeft]" });
    expect(body).not.toHaveAttribute("data-by-key");
  });

  it("줄 단추에 초점을 둔 채 마우스로 다른 줄에 가면, 감춰진 단추 대신 그 줄이 초점을 받는다(#111)", async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn();
    const buttons = col.display({ id: "act", cell: ({ row }) => <span className="row-buttons"><button type="button" onClick={() => onDelete(row.id)}>지우기</button></span> });
    const withButton = [...columns, buttons];
    render(<DataTable label="표" columns={withButton} data={rows.slice(0, 3)} getRowId={(r) => String(r.id)} rowNav />);
    const [first, second] = bodyRows();
    const move = (el: Element) => {
      const e = new MouseEvent("mousemove", { bubbles: true });
      Object.defineProperties(e, { movementX: { value: 3 }, movementY: { value: 0 } });
      fireEvent(el, e);
    };
    const button = within(first!).getByRole("button");
    await user.tab();
    while (document.activeElement !== button) await user.tab();
    // 같은 줄 안에서는 단추가 그대로 보이니 옮기지 않는다
    move(first!);
    expect(button).toHaveFocus();
    move(second!);
    expect(first).toHaveFocus();
    expect(second!.parentElement).not.toHaveAttribute("data-by-key");
    await user.keyboard("{Enter}");
    expect(onDelete).not.toHaveBeenCalled();
    // 같은 줄 안에서 움직이다가 표 밖으로 바로 나가도 마찬가지다
    act(() => button.focus());
    move(first!);
    expect(button).toHaveFocus();
    fireEvent.mouseLeave(first!.parentElement!);
    expect(first).toHaveFocus();
    // 마우스로 닫은 창이 초점을 단추에 돌려줄 때도
    await user.click(document.body);
    act(() => button.focus());
    expect(first).toHaveFocus();
    // 단추를 마우스로 누르면 그대로 눌린다
    await user.click(button);
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(button).toHaveFocus();
  });

  it("마우스로 누른 줄도 고른 줄로 보이고, 글쇠는 마우스를 옮긴 뒤에도 그 줄에 움직인다(#111)", async () => {
    const user = userEvent.setup();
    const onRowKey = vi.fn();
    render(<DataTable label="표" columns={columns} data={rows.slice(0, 3)} getRowId={(r) => String(r.id)} rowNav onRowKey={onRowKey} />);
    const [first, second] = bodyRows();
    await user.click(second!);
    await user.hover(first!);
    expect(second).toHaveFocus();
    expect(second).toHaveClass("focus:not-focus-visible:bg-sprout");
    await user.keyboard("{Delete}");
    expect(onRowKey).toHaveBeenLastCalledWith(expect.objectContaining({ key: "Delete" }), rows[1]);
  });

  it("Enter를 누르고 있어 되풀이된 것으로는 다시 열지 않는다", () => {
    const onOpenRow = vi.fn();
    render(<DataTable label="표" columns={columns} data={rows.slice(0, 3)} onOpenRow={onOpenRow} />);
    const [row] = bodyRows();
    row!.focus();
    fireEvent.keyDown(row!, { key: "Enter" });
    fireEvent.keyDown(row!, { key: "Enter", repeat: true });
    expect(onOpenRow).toHaveBeenCalledTimes(1);
  });

  it("아래 줄의 건수 글과 덧붙일 칸을 직접 정할 수 있다", () => {
    render(<DataTable label="표" columns={columns} data={rows} countText={(r) => `오늘 ${r.total}건 중 ${r.from}–${r.to}`} footExtra={<button type="button">덧붙임</button>} />);
    const nav = screen.getByRole("navigation", { name: "쪽 이동" });
    expect(nav).toHaveTextContent("오늘 120건 중 1–50");
    expect(within(nav).getByRole("button", { name: "덧붙임" })).toBeInTheDocument();
  });
});

describe("스크롤 막대가 생기고 없어질 때", () => {
  const show = (tableClass?: string) => {
    const { container, unmount } = render(<DataTable label="표" fill tableClass={tableClass} sideScroll="@max-[800px]:overflow-x-auto" columns={columns} data={rows.slice(0, 2)} />);
    const table = screen.getByRole("table");
    const box = table.parentElement!;
    const cells = [...container.querySelectorAll("tr")].map((tr) => tr.children.length);
    return { table, box, cells, unmount };
  };

  it("열 폭을 정한 표는 늘 상자 폭이라 열이 밀리지 않는다. 막대가 글을 덮지 않게 끝에 빈칸이 있고 읽히지 않는다", () => {
    const { table, box, cells } = show("table-fixed");
    expect(table).toHaveClass("w-[100cqw]");
    expect(box).toHaveClass("overflow-x-hidden", "@max-[800px]:overflow-x-auto");
    expect(box.closest(".rounded-panel")).toHaveClass("@container");
    expect(cells).toEqual([3, 3, 3]);
    expect(screen.getAllByRole("columnheader")).toHaveLength(2);
    expect(within(bodyRows()[0]!).getAllByRole("cell")).toHaveLength(2);
  });

  it("글 길이로 열을 나누는 표는 넘치면 옆으로 넘길 수 있게 그대로 둔다", () => {
    const { table, box, cells } = show();
    expect(table).toHaveClass("w-full");
    expect(box).toHaveClass("overflow-x-auto");
    expect(cells).toEqual([2, 2, 2]);
  });
});

describe("쪽을 넘길 때", () => {
  const scroller = () => screen.getByRole("table").parentElement!;

  it("쪽·한 쪽의 줄 수·정렬·거르기를 바꾸면 맨 위부터 보인다. 같은 목록을 다시 받을 때는 보던 자리 그대로", async () => {
    const server = { total: 120, pageIndex: 0, onPageChange: () => {}, sorting: [], onSortingChange: () => {} };
    const table = (over: object, more: object = {}) => <DataTable label="표" fill columns={columns} data={rows.slice(0, 50)} pageResetKey="a" server={{ ...server, ...over }} {...more} />;
    const { rerender } = render(table({}));
    const down = () => {
      scroller().scrollTop = 700;
    };
    down();
    rerender(table({ total: 121 }, { data: [...rows.slice(0, 50)] }));
    expect(scroller().scrollTop).toBe(700);
    rerender(table({ pageIndex: 1 }));
    expect(scroller().scrollTop).toBe(0);
    down();
    rerender(table({ pageIndex: 1 }, { pageSize: 20 }));
    expect(scroller().scrollTop).toBe(0);
    down();
    rerender(table({ pageIndex: 1, sorting: [{ id: "name", desc: true }] }, { pageSize: 20 }));
    expect(scroller().scrollTop).toBe(0);
    down();
    rerender(table({ pageIndex: 1, sorting: [{ id: "name", desc: true }] }, { pageSize: 20, pageResetKey: "b" }));
    expect(scroller().scrollTop).toBe(0);
  });

  it("누르던 쪽 단추가 꺼지면 초점은 지금 쪽 번호로 옮긴다", async () => {
    const user = userEvent.setup();
    render(<DataTable label="표" columns={columns} data={rows} />);
    await user.click(screen.getByRole("button", { name: "다음 쪽" }));
    expect(screen.getByRole("button", { name: "다음 쪽" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "다음 쪽" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "3쪽" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "맨 처음" }));
    expect(screen.getByRole("button", { name: "1쪽" })).toHaveFocus();
  });
});

describe("줄의 움직임", () => {
  let stub: ReturnType<typeof stubAnimate>;
  beforeEach(() => {
    stub = stubAnimate();
    // jsdom은 자리를 재지 못하므로 줄마다 40px씩 아래에 있는 것으로 친다.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const tr = this.closest("tr");
      return new DOMRect(0, tr?.parentElement ? [...tr.parentElement.children].indexOf(tr) * 40 : 0, 600, 40);
    });
    vi.spyOn(Element.prototype, "getClientRects").mockImplementation(() => [new DOMRect(0, 0, 600, 40)] as unknown as DOMRectList);
  });
  afterEach(() => {
    stub.restore();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const some = rows.slice(0, 4);
  const table = (data: Row[], key = "a", open?: number) => <DataTable label="표" columns={columns} data={data} getRowId={(r) => String(r.id)} pageResetKey={key} onOpenRow={() => {}} closeGaps savedList="products" isSelected={(r) => r.id === open} />;
  const moved = () => stub.played.filter((p) => p.ms === DUR.move && !p.el.closest("[data-leaving]") && p.el.matches("tr"));

  it("처리해서 빠진 줄은 바로 없어져 그림만 옅어지고, 아래 줄만 있던 자리에서 올라온다", () => {
    const { rerender } = render(table(some));
    expect(stub.played).toHaveLength(0);
    rerender(table(some.filter((r) => r.id !== 2)));
    expect(bodyRows()).toHaveLength(3);
    expect(document.querySelector("[data-leaving]")).toHaveTextContent("고객002");
    expect(moved().map((p) => (p.el as HTMLElement).dataset.row)).toEqual(["3", "4"]);
    expect((moved()[0]!.frames as Keyframe[])[0]).toEqual({ transform: "translateY(40px)" });
  });

  it("줄이 빠져 칸이 표 밖에서부터 옮겨 오는 동안에는 가로 스크롤 막대를 막고, 끝나면 푼다. 본래 넘치던 표는 그대로(F111)", () => {
    // 줄이 넷이면 칸이 40px 더 오른쪽에 있다.
    const spy = vi.mocked(Element.prototype.getBoundingClientRect);
    const was = spy.getMockImplementation()!;
    spy.mockImplementation(function (this: Element) {
      return this.matches("th") ? new DOMRect(bodyRows().length * 40, 0, 600, 40) : was.call(this);
    });
    const { rerender } = render(table(some));
    const box = screen.getByRole("table").parentElement!;
    rerender(table(some.slice(1)));
    expect(box.style.overflowX).toBe("hidden");
    // 잇달아 빠지면 마지막 것이 끝날 때 푼다
    const first = stub.played.filter((p) => p.el.matches("td, th"));
    rerender(table(some.slice(2)));
    first.forEach((p) => p.finish());
    expect(box.style.overflowX).toBe("hidden");
    stub.played.filter((p) => p.el.matches("td, th")).forEach((p) => p.finish());
    expect(box.style.overflowX).toBe("");
    vi.spyOn(box, "scrollWidth", "get").mockReturnValue(900);
    rerender(table(some.slice(3)));
    expect(box.style.overflowX).toBe("");
  });

  it("조건을 바꿔 새 목록을 기다린 뒤 달라진 줄, 위에 새로 끼어 밀려난 줄에는 쓰지 않는다", () => {
    const listed = (data: Row[], key: string, outdated = false) => (
      <DataTable label="표" columns={columns} data={data} getRowId={(r) => String(r.id)} pageResetKey={key} onOpenRow={() => {}} closeGaps outdated={outdated} />
    );
    const { rerender } = render(listed(some, "a"));
    rerender(listed(some, "b", true));
    rerender(listed(some.slice(2), "b"));
    expect(stub.played).toHaveLength(0);
    rerender(listed([rows[8]!, some[2]!], "b"));
    expect(stub.played).toHaveLength(0);
    // 빠진 만큼 끝에 채워진 것은 빠진 것이다.
    rerender(listed([some[2]!, rows[9]!], "b"));
    expect(document.querySelector("[data-leaving]")).toHaveTextContent("고객009");
  });

  it("거르기를 바꿔 달라진 줄과 새로 온 줄에는 쓰지 않는다. 움직임 줄이기면 없다", () => {
    const { rerender } = render(table(some));
    rerender(table(some.slice(1), "b"));
    rerender(table(some, "b"));
    expect(stub.played).toHaveLength(0);
    stubReducedMotion();
    rerender(table(some.slice(2), "b"));
    expect(stub.played).toHaveLength(0);
    expect(document.querySelector("[data-leaving]")).toBeNull();
  });

  it("저장한 줄은 보이는 대로 한 번 초록으로 물들고, 늦게 나타난 줄과 다른 표의 것은 물들지 않는다", () => {
    vi.useFakeTimers();
    const { rerender } = render(table(some));
    const tinted = () => stub.played.filter((p) => p.ms === DUR.saved && p.el.matches("tr")).map((p) => (p.el as HTMLElement).dataset.row);
    markSaved("customers", [1]);
    markSaved("products", [2, 9]);
    vi.advanceTimersByTime(60);
    expect(tinted()).toEqual(["2"]);
    rerender(table([...some, { id: 9, name: "새 상품" }], "b"));
    expect(tinted()).toEqual(["2", "9"]);
    markSaved("products", [10]);
    vi.setSystemTime(Date.now() + 7000);
    rerender(table([...some, { id: 10, name: "늦은 상품" }], "c"));
    expect(tinted()).toEqual(["2", "9"]);
  });

  it("목록을 다시 받는 중이면 바뀌기 전 값을 물들이지 않고, 새 값이 온 뒤에 물들인다", () => {
    vi.useFakeTimers();
    const at = (data: Row[], refreshing: boolean) => <DataTable label="표" columns={columns} data={data} getRowId={(r) => String(r.id)} savedList="products" onOpenRow={() => {}} refreshing={refreshing} />;
    const { rerender } = render(at(some, false));
    markSaved("products", [2], ["name"]);
    // 다시 받기가 시작됐다고 표가 알기 전에 다시 그려져도(판이 닫힐 때 등) 기다린다
    rerender(at(some, false));
    expect(stub.played).toHaveLength(0);
    rerender(at(some, true));
    vi.advanceTimersByTime(300);
    expect(stub.played).toHaveLength(0);
    const next = some.map((r) => (r.id === 2 ? { ...r, name: "바뀐 이름" } : r));
    rerender(at(next, false));
    const tinted = stub.played.filter((p) => p.ms === DUR.saved).map((p) => p.el.textContent);
    expect(tinted).toHaveLength(2);
    expect(tinted[1]).toBe("바뀐 이름");
  });

  it("새로 받지 못해 앞 값이 남아 있으면 물들이지 않고, 나중에 새 값이 오면 물들인다", () => {
    vi.useFakeTimers();
    function Page({ data, ...over }: { data: Row[]; refreshing?: boolean; stale?: boolean }) {
      useKeepSaved("products", !!over.stale);
      return <DataTable label="표" columns={columns} data={data} getRowId={(r) => String(r.id)} savedList="products" onOpenRow={() => {}} {...over} />;
    }
    const at = (data: Row[], over: { refreshing?: boolean; stale?: boolean } = {}) => <Page data={data} {...over} />;
    const { rerender } = render(at(some));
    markSaved("products", [2], ["name"]);
    rerender(at(some, { refreshing: true }));
    vi.advanceTimersByTime(100);
    rerender(at(some, { stale: true }));
    vi.advanceTimersByTime(7000);
    rerender(at(some, { stale: true, refreshing: true }));
    expect(stub.played).toHaveLength(0);
    rerender(at(some.map((r) => (r.id === 2 ? { ...r, name: "바뀐 이름" } : r))));
    const tinted = stub.played.filter((p) => p.ms === DUR.saved).map((p) => p.el.textContent);
    expect(tinted).toHaveLength(2);
    expect(tinted[1]).toBe("바뀐 이름");
  });

  it("저장한 뒤 목록을 못 받아 표 대신 오류 카드가 보였어도, 표가 돌아오면 물들인다", () => {
    vi.useFakeTimers();
    function Page({ data }: { data?: Row[] }) {
      useKeepSaved("products", !data);
      return data ? <DataTable label="표" columns={columns} data={data} getRowId={(r) => String(r.id)} savedList="products" onOpenRow={() => {}} /> : <p>불러오지 못했어요</p>;
    }
    const names = () => stub.played.filter((p) => p.ms === DUR.saved).map((p) => p.el.textContent);
    // 저장이 먼저, 오류 카드가 나중
    const { rerender } = render(<Page data={some} />);
    markSaved("products", [2], ["name"]);
    rerender(<Page />);
    vi.advanceTimersByTime(20_000);
    rerender(<Page data={some} />);
    expect(names()).toHaveLength(2);
    // 오류 카드가 보이는 동안 저장
    rerender(<Page />);
    markSaved("products", [1], ["name"]);
    vi.advanceTimersByTime(20_000);
    rerender(<Page data={some} />);
    expect(names()).toHaveLength(4);
    // 돌아온 표에 그 줄이 없으면 오래 기다리지 않고 잊는다
    rerender(<Page />);
    markSaved("products", [99], ["name"]);
    vi.advanceTimersByTime(100);
    rerender(<Page data={some} />);
    vi.advanceTimersByTime(7000);
    rerender(<Page data={[...some, { id: 99, name: "늦은 줄" }]} />);
    expect(names()).toHaveLength(4);
  });

  it("오류 카드에서 다시 받는 답이 늦거나 또 실패해도, 목록이 온 때부터 세어 물들인다", async () => {
    vi.useFakeTimers();
    let answer!: (rows: Row[]) => void;
    let fail!: (e: Error) => void;
    let tries = 0;
    function Page() {
      const list = useQuery({ queryKey: ["줄"], retry: false, queryFn: () => (++tries === 1 ? Promise.reject(new Error("끊김")) : new Promise<Row[]>((ok, no) => ((answer = ok), (fail = no)))) });
      useKeepSaved("products", !list.isSuccess);
      if (list.isError) return <button onClick={() => void list.refetch()}>다시 시도</button>;
      // 다시 받는 동안에는 화면들처럼 뼈대만 있는 표가 보인다.
      return <DataTable label="표" columns={columns} data={list.data} loading={list.isPending} getRowId={(r) => String(r.id)} savedList="products" onOpenRow={() => {}} />;
    }
    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Page />
      </QueryClientProvider>,
    );
    markSaved("products", [2], ["name"]);
    await pass(100);
    // 다시 받아도 또 못 받고, 한참 뒤에 한 번 더 받는다.
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await pass(20_000);
    fail(new Error("또 끊김"));
    await pass(20_000);
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await pass(20_000);
    expect(screen.getByRole("table", { name: "표" })).toBeInTheDocument();
    expect(stub.played.filter((p) => p.ms === DUR.saved)).toHaveLength(0);
    answer(some);
    await pass(100);
    expect(stub.played.filter((p) => p.ms === DUR.saved)).toHaveLength(2);
  });

  it("판이 열린 줄은 판이 닫힐 때 물들고, 고친 칸은 더 진하다. 움직임 줄이기여도 보인다", () => {
    vi.useFakeTimers();
    stubReducedMotion();
    const { rerender } = render(table(some, "a", 2));
    markSaved("products", [2], ["name"]);
    vi.advanceTimersByTime(60);
    expect(stub.played).toHaveLength(0);
    rerender(table(some));
    expect(stub.played.map((p) => [p.el.tagName, (p.el as HTMLElement).dataset.col, (p.frames as Keyframe[])[0]!.backgroundColor])).toEqual([
      ["TR", undefined, "var(--saved)"],
      ["TD", "name", "var(--saved2)"],
    ]);
  });
});
