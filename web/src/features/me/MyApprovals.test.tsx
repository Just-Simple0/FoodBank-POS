import { screen, waitFor, within } from "@testing-library/react";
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
    renderApp("/me");
    const table = await screen.findByRole("table", { name: "내가 보낸 승인 요청" });
    expect(await within(table).findByText("사유: 이미 등록된 분이에요.")).toBeInTheDocument();
    expect(within(table).getByText("사유를 적지 않았어요.")).toBeInTheDocument();
    expect(within(table).getAllByText(/김관리 · /)).toHaveLength(3);
    // 처리된 요청에는 취소 버튼이 없다
    expect(within(table).getAllByRole("button", { name: /요청 취소$/ })).toHaveLength(1);

    await u.click(within(table).getByRole("button", { name: "고객 등록(박구름 (1948. 3. 12.)) 요청 취소" }));
    const ask = await screen.findByRole("alertdialog");
    await u.click(within(ask).getByRole("button", { name: "요청 취소" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/me/approvals/11/cancel" && c.init?.method === "POST")).toBe(true));
    expect(await within(table).findByText(/내가 취소 · /)).toBeInTheDocument();
    expect(within(table).queryByRole("button", { name: /요청 취소$/ })).not.toBeInTheDocument();
  });

  it("그사이 관리직이 처리했으면 창을 닫고 알린다", async () => {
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
    renderApp("/me");
    const table = await screen.findByRole("table", { name: "내가 보낸 승인 요청" });
    await u.click(await within(table).findByRole("button", { name: /요청 취소$/ }));
    await u.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "요청 취소" }));
    expect(await screen.findByText("관리직이 이미 처리한 요청이에요. 목록에서 결과를 확인하세요.")).toBeInTheDocument();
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
              note: "관리직이 상품을 직접 지웠어요.",
              ...decided,
              payload: { version: "v2", name: "쌀 10kg", category: "곡물", price: 12, barcode: null },
            }),
          ],
        },
      }),
    });
    renderApp("/me");
    const table = await screen.findByRole("table", { name: "내가 보낸 승인 요청" });
    expect(await within(table).findByText("두유 · 음료")).toBeInTheDocument();
    expect(within(table).getByText("쌀 10kg · 곡물")).toBeInTheDocument();
    expect(within(table).getAllByText("상품 삭제")).toHaveLength(2);
    expect(within(table).getByText(/바코드 8800000000017/)).toBeInTheDocument();
    expect(within(table).getByText("사유: 관리직이 상품을 직접 지웠어요.")).toBeInTheDocument();
    // 기다리는 요청만 취소할 수 있다
    expect(within(table).getAllByRole("button", { name: /요청 취소$/ })).toHaveLength(1);
    expect(within(table).getByRole("button", { name: "상품 삭제(두유 · 음료) 요청 취소" })).toBeInTheDocument();
  });

  it("목록을 못 불러오면 빈 목록처럼 보이지 않게 알린다", async () => {
    mockFetch({
      "GET /api/me": () => ({ body: staff() }),
      "GET /api/me/devices": () => ({ body: { devices: [] } }),
      "GET /api/me/approvals": () => ({ status: 503, body: { error: "DB_UNAVAILABLE", message: "잠시 뒤 다시 해 주세요." } }),
    });
    renderApp("/me");
    expect(await screen.findByText("승인 요청을(를) 불러오지 못했어요.")).toBeInTheDocument();
    expect(screen.queryByText("보낸 승인 요청이 없어요.")).not.toBeInTheDocument();
  });
});
