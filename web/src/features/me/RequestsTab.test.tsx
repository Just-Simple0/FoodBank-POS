import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Approval } from "../../api/admin";
import { mockFetch } from "../../test/fetchMock";
import { me } from "../../test/fixtures";
import { renderApp } from "../../test/render";


// 모두 지어낸 가짜 데이터.
afterEach(() => vi.unstubAllGlobals());

const staff = () => me({ user: { id: 2, login: "lee.staff@example.com", displayName: "이사무", role: "staff", status: "active", mainPcOnly: false, pinSet: false } });

const approval = (over: Partial<Approval>): Approval => ({
  id: 11,
  type: "customer_add",
  targetId: null,
  payload: { customer: { name: "박구름", birth: "1948-03-12", status: "지원" }, allowDuplicate: false },
  changes: null,
  status: "pending",
  requestedBy: "lee.staff@example.com",
  requestedByName: "이사무",
  requestedAt: "2026-12-16T01:00:00.000Z",
  decidedBy: null,
  decidedByName: null,
  decidedAt: null,
  note: null,
  result: null,
  ...over,
});

const decided = { decidedBy: "kim.manager@example.com", decidedByName: "김관리", decidedAt: "2026-12-16T02:00:00.000Z" };

const NOT_FOUND = { status: 404, body: { error: "NOT_FOUND", message: "없는 요청이에요." } };

describe("내가 보낸 승인 요청", () => {
  it("결과와 처리한 사람, 거부 사유를 보이고 기다리는 요청만 취소할 수 있다", async () => {
    const u = userEvent.setup();
    let rows = [
      approval({}),
      approval({ id: 12, status: "rejected", note: "이미 등록된 분이에요.", ...decided, payload: { customer: { name: "최바다", birth: null, status: "지원" } } }),
      approval({ id: 13, status: "rejected", ...decided, payload: { customer: { name: "한들", birth: null, status: "지원" } } }),
      approval({ id: 14, status: "approved", ...decided, payload: { customer: { name: "윤솔", birth: null, status: "지원" } } }),
    ];
    const { calls } = mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      "GET /api/me/devices": () => ({ body: { devices: [] } }),
      "GET /api/me/approvals": () => ({ body: { approvals: rows } }),
      "POST /api/me/approvals/11/cancel": () => {
        rows = rows.map((a) => (a.id === 11 ? { ...a, status: "cancelled", decidedBy: a.requestedBy, decidedAt: "2026-12-16T03:00:00.000Z" } : a));
        return { body: { approval: rows[0] } };
      },
    });
    renderApp("/me/requests");
    const table = await screen.findByRole("table", { name: "내가 보낸 승인 요청" });
    expect(await within(table).findByText("사유: 이미 등록된 분이에요.")).toBeInTheDocument();
    expect(within(table).getByText("사유를 적지 않았어요.")).toBeInTheDocument();
    expect(within(table).getAllByText(/김관리 · /)).toHaveLength(3);
    expect(screen.getByText("최근 100건까지 · 4건 중 대기 1건")).toBeInTheDocument();
    // 처리된 요청을 열면 취소 버튼이 없다
    await u.click(within(table).getByText("윤솔"));
    expect(await screen.findByRole("complementary", { name: "고객 등록 요청" })).toHaveTextContent(/김관리 · .+에 승인해서 반영됐어요\./);
    expect(screen.queryByRole("button", { name: "요청 취소" })).not.toBeInTheDocument();
    await u.keyboard("{Delete}{Escape}");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    await u.click(within(table).getByText("박구름"));
    await u.click(await screen.findByRole("button", { name: "요청 취소" }));
    const ask = await screen.findByRole("alertdialog", { name: "고객 등록(박구름) 요청을 취소할까요?" });
    expect(within(ask).getByRole("button", { name: "닫기" })).toHaveFocus();
    await u.click(within(ask).getByRole("button", { name: "요청 취소" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/me/approvals/11/cancel" && c.init?.method === "POST")).toBe(true));
    expect(await screen.findByText("요청을 취소했어요.")).toBeInTheDocument();
    // 판이 닫히고 그 줄로 돌아온다
    expect(await within(table).findByText(/내가 취소 · /)).toBeInTheDocument();
    expect(screen.queryByRole("complementary", { name: "고객 등록 요청" })).not.toBeInTheDocument();
    await waitFor(() => expect(within(table).getByRole("row", { name: /박구름/ })).toHaveFocus());
  });

  it("판이 열린 채 ↑↓로 옮기면 판이 따라오고 Delete는 그 요청을 묻는다. 여닫아도 방문 기록이 쌓이지 않는다", async () => {
    const u = userEvent.setup();
    const rows = [approval({}), approval({ id: 12, payload: { customer: { name: "최바다", birth: null, status: "지원" } } })];
    mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      "GET /api/me/devices": () => ({ body: { devices: [] } }),
      "GET /api/me/approvals": () => ({ body: { approvals: rows } }),
    });
    const { router } = renderApp("/me");
    await u.click(await screen.findByRole("tab", { name: "내 요청" }));
    const table = await screen.findByRole("table", { name: "내가 보낸 승인 요청" });
    for (let i = 0; i < 2; i++) {
      await u.click(await within(table).findByText("박구름"));
      await screen.findByRole("complementary", { name: "고객 등록 요청" });
      await u.keyboard("{Escape}");
      await waitFor(() => expect(router.state.location.pathname).toBe("/me/requests"));
    }
    await u.click(within(table).getByText("박구름"));
    await screen.findByRole("complementary", { name: "고객 등록 요청" });
    const row = within(table).getByRole("row", { name: /박구름/ });
    act(() => row.focus());
    await u.keyboard("{ArrowDown}");
    await waitFor(() => expect(router.state.location.pathname).toBe("/me/requests/12"));
    // 주소가 먼저 바뀌고 판은 그다음 그리기에서 바뀐다.
    await waitFor(() => expect(screen.getByRole("complementary", { name: "고객 등록 요청" })).toHaveTextContent("최바다"));
    // 초점은 목록에 남아 이어서 넘긴다
    expect(within(table).getByRole("row", { name: /최바다/ })).toHaveFocus();
    await u.keyboard("{Delete}");
    expect(await screen.findByRole("alertdialog", { name: "고객 등록(최바다) 요청을 취소할까요?" })).toBeInTheDocument();
    await u.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe("/me/requests");
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe("/me");
  });

  it("그사이 책임자가 처리했으면 창을 닫고 알린다", async () => {
    const u = userEvent.setup();
    let rows = [approval({})];
    mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      "GET /api/me/devices": () => ({ body: { devices: [] } }),
      "GET /api/me/approvals": () => ({ body: { approvals: rows } }),
      "POST /api/me/approvals/11/cancel": () => {
        rows = [approval({ status: "approved", ...decided })];
        return { status: 409, body: { error: "APPROVAL_DECIDED", message: "이미 처리된 요청이에요." } };
      },
    });
    renderApp("/me/requests");
    const table = await screen.findByRole("table", { name: "내가 보낸 승인 요청" });
    // 메뉴로 들어오면 첫 줄에 커서가 있어 키보드만으로 된다
    await waitFor(() => expect(within(table).getByRole("row", { name: /박구름/ })).toHaveFocus());
    await u.keyboard("{Delete}");
    await u.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "요청 취소" }));
    expect(await screen.findByText("책임자가 이미 처리한 요청이에요. 목록에서 결과를 확인하세요.")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(await within(table).findByText(/김관리 · /)).toBeInTheDocument();
  });

  it("상품 지우기 요청도 상품 이름·분류와 결과, 거부 사유를 보인다", async () => {
    const product = (over: Partial<Approval>) =>
      approval({
        type: "product_delete",
        targetId: 7,
        payload: { version: "v1", name: "두유", category: "음료", price: 1.5, barcode: "8800000000017" },
        ...over,
      });
    mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      "GET /api/me/devices": () => ({ body: { devices: [] } }),
      "GET /api/me/approvals": () => ({
        body: {
          approvals: [
            product({}),
            product({
              id: 12,
              targetId: 8,
              status: "rejected",
              note: "책임자가 상품을 직접 지웠어요.",
              ...decided,
              payload: { version: "v2", name: "쌀 10kg", category: "곡물", price: 12, barcode: null },
            }),
          ],
        },
      }),
    });
    renderApp("/me/requests");
    const table = await screen.findByRole("table", { name: "내가 보낸 승인 요청" });
    expect(await within(table).findByRole("row", { name: /두유 음료 · 1\.5점 상품 지우기/ })).toBeInTheDocument();
    expect(within(table).getByRole("row", { name: /쌀 10kg 곡물 · 12점 상품 지우기/ })).toBeInTheDocument();
    expect(within(table).getAllByText("상품 삭제")).toHaveLength(2);
    expect(within(table).getByText(/바코드 8800000000017/)).toBeInTheDocument();
    expect(within(table).getByText("사유: 책임자가 상품을 직접 지웠어요.")).toBeInTheDocument();
  });

  it("거부 사유나 꼬리말이 있어 높은 줄은 판이 열려도 그 줄을 그대로 둔다(줄 높이가 달라지면 여닫을 때 글이 모두 비었다 나온다)", async () => {
    const u = userEvent.setup();
    mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      "GET /api/me/approvals": () => ({
        body: {
          approvals: [
            approval({}),
            approval({ id: 12, status: "rejected", note: "생년월일을 다시 확인해 주세요.", ...decided }),
            approval({ id: 13, type: "product_delete", payload: { name: "두유", category: "음료", price: 1.5, barcode: "8800000000017" } }),
          ],
        },
      }),
    });
    renderApp("/me/requests");
    const table = await screen.findByRole("table", { name: "내가 보낸 승인 요청" });
    await within(table).findByText("박구름", { selector: "tr[data-row='11'] *" });
    const tall = (text: string) => within(table).getByText(text).closest("tr")!.dataset.row;
    const check = () => {
      expect(tall("사유: 생년월일을 다시 확인해 주세요.")).toBe("12");
      expect(tall("바코드 8800000000017")).toBe("13");
    };
    check();
    await u.click(within(table).getByText("박구름", { selector: "tr[data-row='11'] *" }));
    await screen.findByRole("complementary", { name: "고객 등록 요청" });
    expect(within(table).queryByRole("columnheader", { name: "내용" })).not.toBeInTheDocument();
    check();
  });

  it("고친 칸은 예전 값과 요청한 값으로, 바로 저장된 비고와 고객 연락처까지 보인다", async () => {
    const u = userEvent.setup();
    mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      "GET /api/me/approvals": () => ({
        body: {
          approvals: [
            approval({
              id: 21,
              type: "customer_update",
              targetId: 7,
              payload: { version: "v1", rest: "x", noteSaved: true },
              changes: { region1: { from: "가나동", to: "" }, phonePrimary: { from: "01000004471", to: "01000004479" } },
              target: { name: "한여름", birth: "1961-11-30" },
            }),
          ],
        },
      }),
      "GET /api/customers/7": () => ({ body: { customer: { id: 7, name: "한여름", birth: "1961-11-30", gender: "남", phonePrimary: "01000004471" } } }),
    });
    renderApp("/me/requests");
    const table = await screen.findByRole("table", { name: "내가 보낸 승인 요청" });
    expect(await within(table).findByText("행정구역 가나동 → 없음 외 1칸")).toBeInTheDocument();
    expect(within(table).getByText("비고는 바로 저장")).toBeInTheDocument();
    await waitFor(() => expect(within(table).getByRole("row", { name: /한여름/ })).toHaveFocus());
    await u.keyboard("{Enter}");
    const panel = await screen.findByRole("complementary", { name: "고객 수정 요청" });
    expect(within(panel).getByRole("status")).toHaveTextContent("책임자가 아직 처리하지 않았어요. 이 요청의 내용은 승인하면 반영돼요.");
    expect(await within(panel).findByText("남 · 1961. 11. 30. · 010-0000-4471")).toBeInTheDocument();
    expect(within(panel).getByRole("row", { name: "전화번호 010-0000-4471 010-0000-4479" })).toBeInTheDocument();
    expect(within(panel).getByRole("columnheader", { name: "요청할 때 값" })).toBeInTheDocument();
    expect(within(panel).getByText(/승인 없이 바로 저장했어요 · /)).toBeInTheDocument();
    // 판에서 Delete를 눌러도 묻는다. 남는 비고를 알린다.
    expect(within(panel).getAllByRole("button", { name: "닫기" }).at(-1)).toHaveFocus();
    await u.keyboard("{Delete}");
    const ask = await screen.findByRole("alertdialog", { name: "고객 수정(한여름) 요청을 취소할까요?" });
    expect(ask).toHaveTextContent("같이 고친 비고는 이미 저장돼 있어서 그대로예요.");
    await u.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    // 창만 닫히고 판은 그대로, 다시 Esc면 판이 닫히고 그 줄로
    expect(screen.getByRole("complementary", { name: "고객 수정 요청" })).toBeInTheDocument();
    await u.keyboard("{Escape}");
    await waitFor(() => expect(within(table).getByRole("row", { name: /한여름/ })).toHaveFocus());
  });

  it("처리된 요청을 열면 봤다고 알리고 내 알림을 새로 받는다. 실패해도 아무 표시가 없다", async () => {
    const u = userEvent.setup();
    const { calls } = mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      "GET /api/me/approvals": () => ({
        body: { approvals: [approval({}), approval({ id: 12, status: "approved", ...decided }), approval({ id: 13, status: "rejected", note: "사진이 흐려요.", ...decided, payload: { customer: { name: "한들", birth: null, status: "지원" } } })] },
      }),
      "POST /api/me/approvals/12/seen": () => ({}),
    });
    const { qc, router } = renderApp("/me/requests/11");
    qc.setQueryData(["me", "notifications", "open"], []);
    const seen = () => calls.filter((c) => c.url.endsWith("/seen")).map((c) => c.url);
    await screen.findByRole("complementary", { name: "고객 등록 요청" });
    expect(seen()).toEqual([]);
    await act(() => router.navigate("/me/requests/12"));
    await waitFor(() => expect(qc.getQueryState(["me", "notifications", "open"])?.isInvalidated).toBe(true));
    expect(seen()).toEqual(["/api/me/approvals/12/seen"]);
    // 서버에 아직 없는 주소(404)여도 조용히
    await u.click(screen.getByText("한들"));
    expect(await screen.findByText("사진이 흐려요.")).toBeInTheDocument();
    await waitFor(() => expect(seen()).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("없는 주소예요.")).not.toBeInTheDocument();
  });

  it("볼 수 없게 된 고객은 이름 없이, 엑셀 올리기는 고른 방식과 중단될 고객 수까지 보인다", async () => {
    const u = userEvent.setup();
    mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      "GET /api/me/approvals": () => ({
        body: {
          approvals: [
            approval({ id: 31, type: "customer_update", targetId: 9, payload: {}, changes: { region1: { from: "가나동", to: "다라동" } }, target: null, targetHidden: true }),
            approval({ id: 32, type: "customer_bulk_upload", status: "rejected", ...decided, payload: { mode: "all-support-stop-others", rowCount: 48, summary: { new: 6, update: 42, stop: 12 } } }),
          ],
        },
      }),
    });
    renderApp("/me/requests");
    const table = await screen.findByRole("table", { name: "내가 보낸 승인 요청" });
    expect(await within(table).findByText("지금 볼 수 없는 고객")).toBeInTheDocument();
    expect(within(table).getByText("모두 지원으로 · 명단에 없는 지원 고객 12명 중단")).toBeInTheDocument();
    await u.click(within(table).getByText("고객 명단"));
    const panel = await screen.findByRole("complementary", { name: "고객 엑셀 올리기 요청" });
    expect(within(panel).getByText("올린 줄 48명")).toBeInTheDocument();
    expect(within(panel).getByRole("row", { name: "중단될 고객 12명" })).toBeInTheDocument();
    expect(within(panel).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["항목", "요청한 값"]);
    expect(within(panel).getByText("다시 올리려면 고객 탭의 ‘엑셀 올리기’를 써요.")).toBeInTheDocument();
  });

  it("엑셀 올리기 요청은 올린 파일 이름으로 보인다", async () => {
    const u = userEvent.setup();
    const bulk = approval({ id: 33, type: "customer_bulk_upload", payload: { mode: "file", rowCount: 2, fileName: "12월 명단.xlsx", summary: { new: 1, update: 1, stop: 0 } } });
    mockFetch({ "GET /api/me": () => ({ body: staff() }), "GET /api/me/approvals": () => ({ body: { approvals: [bulk] } }) });
    renderApp("/me/requests");
    const table = await screen.findByRole("table", { name: "내가 보낸 승인 요청" });
    await u.click(await within(table).findByText("12월 명단.xlsx"));
    const panel = await screen.findByRole("complementary", { name: "고객 엑셀 올리기 요청" });
    expect(within(panel).getByText("12월 명단.xlsx")).toBeInTheDocument();
    expect(within(panel).getByText("올린 줄 2명")).toBeInTheDocument();
  });

  it("주소로 바로 연 요청이 목록에 없으면 판에 알린다", async () => {
    mockFetch({ "GET /api/me": () => ({ body: staff() }), "GET /api/me/approvals": () => ({ body: { approvals: [approval({})] } }), "GET /api/me/approvals/999": () => NOT_FOUND });
    renderApp("/me/requests/999");
    expect(await screen.findByText("이 요청을 찾지 못했어요")).toBeInTheDocument();
  });

  it("오래된 요청을 잠깐 못 읽으면 없는 요청이라 하지 않고 다시 부르게 한다", async () => {
    let down = true;
    mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      "GET /api/me/approvals": () => ({ body: { approvals: [approval({})] } }),
      "GET /api/me/approvals/5": () => (down ? { status: 503, body: { error: "DB_UNAVAILABLE", message: "잠시 뒤 다시 해 주세요." } } : { body: { approval: approval({ id: 5, status: "rejected", note: "사진이 흐려요.", ...decided }) } }),
      "POST /api/me/approvals/5/seen": () => ({}),
    });
    renderApp("/me/requests/5");
    expect(await screen.findByText("이 요청을 불러오지 못했어요")).toBeInTheDocument();
    expect(screen.queryByText("이 요청을 찾지 못했어요")).not.toBeInTheDocument();
    down = false;
    await userEvent.click(screen.getByRole("button", { name: "다시 불러오기" }));
    expect(await screen.findByText("사진이 흐려요.")).toBeInTheDocument();
  });

  it("열어 둔 요청이 정리돼 없어졌으면(404) 예전 내용을 남기지 않는다", async () => {
    let rows = [approval({}), approval({ id: 5, status: "rejected", note: "사진이 흐려요.", ...decided })];
    mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      "GET /api/me/approvals": () => ({ body: { approvals: rows } }),
      "GET /api/me/approvals/5": () => NOT_FOUND,
      "POST /api/me/approvals/5/seen": () => ({}),
    });
    const { qc } = renderApp("/me/requests/5");
    expect(await screen.findByText("사진이 흐려요.")).toBeInTheDocument();
    rows = [approval({})];
    await act(() => qc.invalidateQueries({ queryKey: ["me", "approvals"] }));
    expect(await screen.findByText("이 요청을 찾지 못했어요")).toBeInTheDocument();
    expect(screen.queryByText("사진이 흐려요.")).not.toBeInTheDocument();
  });

  it("없다고 확인된 뒤 잠깐 못 읽어도 예전 내용을 되살리지 않는다", async () => {
    let rows = [approval({}), approval({ id: 5, status: "rejected", note: "사진이 흐려요.", ...decided })];
    let one: { status: number; body: unknown } = NOT_FOUND;
    const { calls } = mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      "GET /api/me/approvals": () => ({ body: { approvals: rows } }),
      "GET /api/me/approvals/5": () => one,
      "POST /api/me/approvals/5/seen": () => ({}),
    });
    const { qc } = renderApp("/me/requests/5");
    expect(await screen.findByText("사진이 흐려요.")).toBeInTheDocument();
    rows = [approval({})];
    await act(() => qc.invalidateQueries({ queryKey: ["me", "approvals"] }));
    expect(await screen.findByText("이 요청을 찾지 못했어요")).toBeInTheDocument();
    one = { status: 500, body: { error: "X", message: "x" } };
    const asked = () => calls.filter((c) => c.url === "/api/me/approvals/5").length;
    const before = asked();
    await act(() => qc.invalidateQueries({ queryKey: ["me", "approvals"] }));
    await waitFor(() => expect(asked()).toBeGreaterThan(before));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(screen.queryByText("사진이 흐려요.")).not.toBeInTheDocument();
    expect(screen.getByText("이 요청을 찾지 못했어요")).toBeInTheDocument();
  });

  it("없다고 확인된 요청은 목록에 갔다가 다시 열어도 다시 읽힐 때까지 예전 내용을 보이지 않는다", async () => {
    const old = approval({ id: 5, status: "rejected", note: "사진이 흐려요.", ...decided });
    let rows = [approval({}), old];
    let one: { status?: number; body: unknown } = { body: { approval: old } };
    const { calls } = mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      "GET /api/me/approvals": () => ({ body: { approvals: rows } }),
      "GET /api/me/approvals/5": () => one,
      "POST /api/me/approvals/5/seen": () => ({}),
    });
    const { qc, router } = renderApp("/me/requests/5");
    expect(await screen.findByText("사진이 흐려요.")).toBeInTheDocument();
    rows = [approval({})];
    // 한 건 읽기로 내용을 받아 둔 뒤 없어진다.
    await act(() => qc.invalidateQueries({ queryKey: ["me", "approvals"] }));
    one = NOT_FOUND;
    await act(() => qc.invalidateQueries({ queryKey: ["me", "approvals"] }));
    expect(await screen.findByText("이 요청을 찾지 못했어요")).toBeInTheDocument();
    await act(() => router.navigate("/me/requests"));
    await waitFor(() => expect(screen.queryByText("이 요청을 찾지 못했어요")).not.toBeInTheDocument());
    // 다시 열 때 잠깐 못 읽어도 예전 내용은 나오지 않는다.
    one = { status: 500, body: { error: "X", message: "x" } };
    const asked = () => calls.filter((c) => c.url === "/api/me/approvals/5").length;
    const before = asked();
    await act(() => router.navigate("/me/requests/5"));
    expect(await screen.findByText("이 요청을 찾지 못했어요")).toBeInTheDocument();
    await act(() => qc.invalidateQueries({ queryKey: ["me", "approvals"] }));
    expect(asked()).toBeGreaterThan(before);
    expect(qc.getQueryState(["me", "approvals", "one", 5])?.status).toBe("error");
    expect(screen.getByText("이 요청을 찾지 못했어요")).toBeInTheDocument();
    expect(screen.queryByText("사진이 흐려요.")).not.toBeInTheDocument();
    // 다시 읽히면 보인다.
    one = { body: { approval: old } };
    await act(() => qc.invalidateQueries({ queryKey: ["me", "approvals"] }));
    expect(await screen.findByText("사진이 흐려요.")).toBeInTheDocument();
  });

  it("목록에서 빠진 오래된 요청도 열어 둔 동안은 그대로 보인다", async () => {
    const old = approval({ id: 5, status: "rejected", note: "사진이 흐려요.", ...decided });
    let rows = [approval({}), old];
    mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      "GET /api/me/approvals": () => ({ body: { approvals: rows } }),
      "GET /api/me/approvals/5": () => ({ body: { approval: old } }),
      "POST /api/me/approvals/5/seen": () => ({}),
    });
    const { qc } = renderApp("/me/requests/5");
    expect(await screen.findByText("사진이 흐려요.")).toBeInTheDocument();
    rows = [approval({})];
    await act(() => qc.invalidateQueries({ queryKey: ["me", "approvals"] }));
    expect(await screen.findByText("사진이 흐려요.")).toBeInTheDocument();
    expect(screen.queryByText("이 요청을 찾지 못했어요")).not.toBeInTheDocument();
  });

  it("닫은 뒤 목록에서 빠진 요청을 다시 열었는데 못 읽으면, 예전 내용 대신 다시 부르게 한다", async () => {
    let rows = [approval({}), approval({ id: 5, status: "rejected", note: "사진이 흐려요.", ...decided })];
    mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      "GET /api/me/approvals": () => ({ body: { approvals: rows } }),
      "GET /api/me/approvals/5": () => ({ status: 503, body: { error: "DB_UNAVAILABLE", message: "잠시 뒤 다시 해 주세요." } }),
      "POST /api/me/approvals/5/seen": () => ({}),
    });
    const { qc, router } = renderApp("/me/requests/5");
    expect(await screen.findByText("사진이 흐려요.")).toBeInTheDocument();
    await act(() => router.navigate("/me/requests"));
    rows = [approval({})];
    await act(() => qc.invalidateQueries({ queryKey: ["me", "approvals"] }));
    await waitFor(() => expect(screen.queryByText(/사진이 흐려요/)).not.toBeInTheDocument());
    await act(() => router.navigate("/me/requests/5"));
    expect(await screen.findByText("이 요청을 불러오지 못했어요")).toBeInTheDocument();
    expect(screen.queryByText("사진이 흐려요.")).not.toBeInTheDocument();
  });

  it("책임자에게는 이 탭이 없고, 주소로 들어오면 내 정보로 간다", async () => {
    const { calls } = mockFetch({ "GET /api/me": () => ({ body: me() }), "GET /api/me/devices": () => ({ body: { devices: [] } }) });
    const { router } = renderApp("/me/requests/11");
    expect(await screen.findByRole("heading", { level: 1, name: "내 정보" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/me");
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    expect(calls.some((c) => c.url.startsWith("/api/me/approvals"))).toBe(false);
  });

  it("목록을 못 불러오면 빈 목록처럼 보이지 않게 알린다", async () => {
    mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      "GET /api/me/devices": () => ({ body: { devices: [] } }),
      "GET /api/me/approvals": () => ({ status: 503, body: { error: "DB_UNAVAILABLE", message: "잠시 뒤 다시 해 주세요." } }),
    });
    renderApp("/me/requests");
    expect(await screen.findByText("승인 요청을 불러오지 못했어요")).toBeInTheDocument();
    expect(screen.queryByText("보낸 승인 요청이 없어요.")).not.toBeInTheDocument();
  });
});
