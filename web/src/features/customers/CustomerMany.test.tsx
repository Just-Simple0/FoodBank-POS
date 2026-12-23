import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CustomerView, SameCustomer } from "../../api/customers";
import { mockFetch } from "../../test/fetchMock";
import { me } from "../../test/fixtures";
import { stubGlow } from "../../test/motion";
import { renderApp } from "../../test/render";

// 모두 지어낸 가짜 데이터.
let glow: ReturnType<typeof stubGlow> | null = null;
afterEach(() => {
  glow?.restore();
  glow = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const view = (id: number, name: string): CustomerView => ({
  id,
  name,
  birth: "1948-03-12",
  gender: "여",
  status: "지원",
  region1: "가나동",
  address: "",
  phonePrimary: null,
  phoneSecondary: null,
  userType: "",
  category: "",
  note: "",
  lastVisit: null,
});
const LIST = `/api/customers?status=${encodeURIComponent("지원")}`;
const listed = (customers: CustomerView[]) => ({ body: { customers, total: customers.length, page: 1, pageSize: 50 } });
const staffMe = () => me({ user: { id: 2, login: "lee.staff@example.com", displayName: "이사무", role: "staff", status: "active", pinSet: false, mainPcOnly: false } });
type Asked = { name: string; birth: string };

function routes(extra: Parameters<typeof mockFetch>[0] = {}, who = me()) {
  return mockFetch({
    "GET /api/me": () => ({ body: who }),
    "GET /api/admin/summary": () => ({ body: { pendingUsers: 0, pendingApprovals: 0, openNotifications: 0 } }),
    [`GET ${LIST}`]: () => listed([view(7, "김하늘")]),
    "GET /api/customers": () => listed([view(7, "김하늘")]),
    "POST /api/customers/batch/check": sameAs(() => []),
    ...extra,
  });
}
const sameAs = (find: (p: Asked) => SameCustomer[]) => (init: RequestInit | undefined) => ({
  body: { rows: (JSON.parse(String(init!.body)).customers as Asked[]).map((p) => ({ same: find(p) })) },
});
const side = () => within(document.querySelector<HTMLElement>("aside.side-panel")!);
const input = (name: string) => side().getByLabelText<HTMLInputElement>(name);
const rows = () => within(screen.getByRole("list", { name: "점검할 고객" })).getAllByRole("listitem");
const ALT_ENTER = "{Alt>}{Enter}{/Alt}";
const CTRL_ENTER = "{Control>}{Enter}{/Control}";
const posts = (calls: { url: string; init: RequestInit | undefined }[], url: string) => calls.filter((c) => c.url === url && c.init?.method === "POST").map((c) => JSON.parse(String(c.init!.body)));

async function open() {
  const user = userEvent.setup();
  const r = renderApp("/customers/new");
  await screen.findByRole("complementary", { name: "고객 추가" });
  await waitFor(() => expect(input("이름")).toHaveFocus());
  return { user, ...r };
}

describe("고객 여러 명 이어서 추가(#38)", () => {
  it("행정구역·구분·분류는 앞과 같게 남고 성별·상태는 처음 값으로. 점검해서 한 번에 추가하면 새 고객이 맨 위에 보인다", async () => {
    glow = stubGlow();
    const { calls } = routes({
      "POST /api/customers/batch": () => ({ status: 201, body: { ids: [21, 22] } }),
      "GET /api/customers?first=21%2C22": () => listed([view(21, "한가람"), view(22, "오하늘"), view(7, "김하늘")]),
    });
    const { user, router } = await open();
    await user.keyboard("한가람{Enter}19520403");
    await user.click(side().getByRole("radio", { name: "여" }));
    await user.click(side().getByRole("radio", { name: "중단" }));
    await user.type(input("행정구역"), "가나동");
    await user.type(input("이용자구분"), "차상위계층");
    // 비고의 Shift+Enter는 줄바꿈이고, Alt+Enter가 하나 더
    await user.type(input("비고"), "첫 줄{Shift>}{Enter}{/Shift}둘째 줄");
    expect(input("비고")).toHaveValue("첫 줄\n둘째 줄");
    await user.keyboard(ALT_ENTER);
    await waitFor(() => expect(input("이름")).toHaveFocus());
    expect(side().getByText("적어 둔 1명")).toBeInTheDocument();
    expect(input("비고")).toHaveValue("");
    expect(input("행정구역")).toHaveValue("가나동");
    expect(input("이용자구분")).toHaveValue("차상위계층");
    expect(side().getAllByText("앞과 같게")).toHaveLength(2);
    expect(side().getByRole("radio", { name: "모름" })).toBeChecked();
    expect(side().getByRole("radio", { name: "지원" })).toBeChecked();
    // 빈 칸이 있으면 쌓지 않는다
    await user.keyboard("오하늘");
    await user.keyboard(ALT_ENTER);
    expect(input("생년월일")).toHaveFocus();
    expect(side().getByText("적어 둔 1명")).toBeInTheDocument();
    await user.keyboard("19600819");
    await user.type(input("행정구역"), " 1");
    expect(side().getAllByText("앞과 같게")).toHaveLength(1);

    await user.click(side().getByRole("button", { name: "2명 점검하기" }));
    await screen.findByRole("complementary", { name: "추가할 고객 점검" });
    expect(rows()[0]).toHaveTextContent("한가람1952. 4. 3. · 여 · 가나동 · 전화번호 없음");
    const go = side().getByRole("button", { name: "2명 추가" });
    await waitFor(() => expect(go).toHaveFocus());
    await user.keyboard(CTRL_ENTER);
    expect((await screen.findAllByText("고객 2명을 추가했어요.")).length).toBeGreaterThan(0);
    await waitFor(() => expect(router.state.location.pathname).toBe("/customers"));
    const [sent] = posts(calls, "/api/customers/batch");
    expect(sent.customers.map((c: Record<string, unknown>) => [c.name, c.birth, c.gender, c.status, c.region1, c.userType, c.note])).toEqual([
      ["한가람", "1952-04-03", "여", "중단", "가나동", "차상위계층", "첫 줄\n둘째 줄"],
      ["오하늘", "1960-08-19", null, "지원", "가나동 1", "차상위계층", ""],
    ]);
    await waitFor(() => expect(glow!.ids()).toEqual(["21", "22"]));
    expect(document.querySelector("tr[data-row]")).toHaveAttribute("data-row", "21");
    // 중단인 고객도 보이게 모든 상태를 연다. 찾는 조건을 바꾸면 보통 순서로 돌아간다
    expect(router.state.location.search).toBe("?status=all");
    expect(screen.getByRole("radio", { name: "전체" })).toBeChecked();
    await user.click(screen.getByRole("radio", { name: "지원" }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
    await waitFor(() => expect(document.querySelector("tr[data-row]")).toHaveAttribute("data-row", "7"));
  });

  it("점검: 틀린 생년월일은 막고 그 자리에서 고친다. 나머지 칸은 펼쳐서 고친다", async () => {
    const { calls } = routes({ "POST /api/customers/batch": () => ({ status: 201, body: { ids: [21, 22] } }) });
    const { user } = await open();
    await user.keyboard("한가람{Enter}19520403");
    await user.keyboard(ALT_ENTER);
    await user.keyboard("서다온{Enter}1955-13-02");
    await user.keyboard(CTRL_ENTER);
    expect(await screen.findByText("생년월일이 달력에 없는 날짜예요. 월과 일을 다시 봐 주세요.")).toBeInTheDocument();
    expect(screen.getByText("오류 1명을 고치거나 빼면 추가할 수 있어요.")).toBeInTheDocument();
    await waitFor(() => expect(rows()[1]).toHaveFocus());
    await user.keyboard("{Enter}");
    expect(screen.getByText("2번째 분 고치기")).toBeInTheDocument();
    expect(input("생년월일")).toHaveFocus();
    expect(side().queryByLabelText("비고")).not.toBeInTheDocument();
    await user.click(side().getByRole("button", { name: "나머지 칸 펼치기(상태·구분·분류·비고)" }));
    expect(side().getByRole("radio", { name: "지원" })).toHaveFocus();
    await user.type(input("비고"), "오전만");
    await user.clear(input("생년월일"));
    await user.type(input("생년월일"), "1955.3.2");
    await user.click(side().getByRole("button", { name: "고치기 끝" }));
    const go = side().getByRole("button", { name: "2명 추가" });
    await waitFor(() => expect(go).toHaveFocus());
    await user.click(go);
    await waitFor(() => expect(posts(calls, "/api/customers/batch")).toHaveLength(1));
    expect(posts(calls, "/api/customers/batch")[0].customers[1]).toMatchObject({ name: "서다온", birth: "1955-03-02", note: "오전만" });
  });

  it("담당자는 N명 승인 요청으로 한 번에 보내고 목록으로 돌아간다", async () => {
    const { calls } = routes({ "POST /api/customers/batch": () => ({ status: 202, body: { approvals: [3, 4] } }) }, staffMe());
    const { user, router } = await open();
    await user.keyboard("한가람{Enter}19520403");
    await user.keyboard(ALT_ENTER);
    expect(side().getByText("다 적었으면 점검하기로 살펴봐요. 추가는 책임자가 승인하면 반영돼요.")).toBeInTheDocument();
    await user.keyboard("한 가람{Enter}1952-04-03");
    await user.keyboard(CTRL_ENTER);
    expect(await screen.findByText("적어 둔 2번째 분과 이름·생년월일이 같아요. 다른 분이면 그대로 둬요.")).toBeInTheDocument();
    expect(screen.getByText("모두 책임자에게 승인 요청으로 가요. 승인하면 목록에 들어가요.")).toBeInTheDocument();
    const go = side().getByRole("button", { name: "2명 승인 요청" });
    await waitFor(() => expect(go).toHaveFocus());
    await user.keyboard(CTRL_ENTER);
    expect((await screen.findAllByText("2명 승인 요청을 보냈어요. 책임자가 승인하면 반영돼요.")).length).toBeGreaterThan(0);
    await waitFor(() => expect(router.state.location.pathname).toBe("/customers"));
    expect(posts(calls, "/api/customers/batch")).toHaveLength(1);
  });

  it("담당자가 답을 못 받으면 뺄 수 없고, 앞서 보낸 것을 같은 번호로 확인한다", async () => {
    let n = 0;
    const { calls } = routes({ "POST /api/customers/batch": () => (++n === 1 ? { status: 503, body: { error: "DB_UNAVAILABLE", message: "잠시 뒤 다시 해 주세요." } } : { status: 202, body: { approvals: [3, 4] } }) }, staffMe());
    const { user, router } = await open();
    await user.keyboard("한가람{Enter}19520403");
    await user.keyboard(ALT_ENTER);
    await user.keyboard("서다온{Enter}19550302");
    await user.keyboard(CTRL_ENTER);
    const go = await side().findByRole("button", { name: "2명 승인 요청" });
    await waitFor(() => expect(go).toHaveFocus());
    await user.keyboard(CTRL_ENTER);
    expect(await screen.findByText(/^저장됐는지 아직 몰라요\./)).toBeInTheDocument();
    rows()[1]!.focus();
    await user.keyboard("{Delete}");
    expect(rows()).toHaveLength(2);
    // 닫으려 하면 저장되지 않았다고 잘라 말하지 않는다
    await user.click(side().getByRole("button", { name: "닫기" }));
    expect(await screen.findByText("앞서 보낸 승인 요청이 들어갔는지 아직 몰라요. 닫으면 내 정보의 ‘내 요청’에서 봐 주세요.")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.click(side().getByRole("button", { name: "2명 승인 요청" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/customers"));
    const [first, second] = posts(calls, "/api/customers/batch");
    expect(second).toEqual(first);
  });

  it("그사이 같은 분이 생겼으면 저장하지 않고 그 줄을 다시 보여 준 뒤, 한 번 더 누르면 본 것으로 보낸다", async () => {
    let there = false;
    let n = 0;
    const { calls } = routes({
      "POST /api/customers/batch/check": sameAs((p) => (there && p.name === "한가람" ? [{ id: 9, region1: "가나동", lastVisit: "2026-12-18" }] : [])),
      "POST /api/customers/batch": () => {
        there = true;
        return ++n === 1
          ? { status: 409, body: { error: "BATCH_BLOCKED", message: "살펴볼 줄이 있어서 아직 하나도 저장하지 않았어요.", details: { rows: [{ row: 1, code: "DUPLICATE", customerIds: [9] }] } } }
          : { status: 201, body: { ids: [21] } };
      },
    });
    const { user, router } = await open();
    await user.keyboard("한가람{Enter}19520403");
    await user.keyboard(ALT_ENTER);
    await user.keyboard(CTRL_ENTER);
    const go = await side().findByRole("button", { name: "1명 추가" });
    await waitFor(() => expect(go).toHaveFocus());
    await user.keyboard(CTRL_ENTER);
    expect(await screen.findByText("이름·생년월일이 같은 고객이 이미 있어요(가나동 · 최근 방문 2026. 12. 18.). 다른 분이면 그대로 둬요.")).toBeInTheDocument();
    await waitFor(() => expect(rows()[0]).toHaveFocus());
    await waitFor(() => expect(go).not.toHaveAttribute("aria-disabled"));
    await user.click(go);
    await waitFor(() => expect(router.state.location.pathname).toBe("/customers"));
    expect(posts(calls, "/api/customers/batch").map((b) => b.seen)).toEqual([[[]], [[9]]]);
  });

  it("불러와 고치기, 적던 것이 있으면 묻기, 적어 둔 채 다른 탭으로 가면 묻기", async () => {
    routes();
    const { user, router } = await open();
    await user.keyboard("한가람{Enter}19520403");
    await user.keyboard(ALT_ENTER);
    await user.keyboard("서다온");
    await user.click(side().getByRole("button", { name: /한가람$/ }));
    const ask = screen.getByRole("group", { name: "‘한가람’을 불러올까요?" });
    expect(within(ask).getByText("아래 칸에 적던 ‘서다온’ 내용이 사라져요.")).toBeInTheDocument();
    expect(within(ask).getByRole("button", { name: "계속 적기" })).toHaveFocus();
    await user.click(within(ask).getByRole("button", { name: "지우고 불러오기" }));
    await screen.findByRole("complementary", { name: "적어 둔 고객 고치기" });
    expect(side().getByText("1번째 분이에요. 고치면 같은 자리로 돌아가요.")).toBeInTheDocument();
    await waitFor(() => expect(input("이름")).toHaveFocus());
    await user.keyboard("솔");
    await user.click(side().getByRole("button", { name: "고쳐서 넣기" }));
    expect(side().getByRole("button", { name: /한가람솔$/ })).toBeInTheDocument();
    expect(input("이름")).toHaveValue("");

    await user.click(screen.getByRole("link", { name: /상품/ }));
    const discard = await screen.findByRole("group", { name: "적어 둔 1명까지 버릴까요?" });
    expect(within(discard).getByText("아직 저장하지 않았어요. 닫으면 적어 둔 1명이 모두 사라져요.")).toBeInTheDocument();
    await user.click(within(discard).getByRole("button", { name: "계속 고치기" }));
    expect(router.state.location.pathname).toBe("/customers/new");
    await user.click(screen.getByRole("link", { name: /상품/ }));
    await user.click(await screen.findByRole("button", { name: "버리고 이동" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/products"));
  });

  it("점검에서 고치고 돌아오면 고친 칸의 오류는 없고, 넣은 보조 전화번호 칸이 보인다. 안 고친 오류는 남는다", async () => {
    routes();
    const { user } = await open();
    await user.keyboard("한가람{Enter}19520403");
    await user.keyboard(ALT_ENTER);
    await user.keyboard("서다온");
    await user.type(input("전화번호"), "12345");
    await user.keyboard(ALT_ENTER);
    expect(side().getByText("생년월일을 적어 주세요.")).toBeInTheDocument();
    await user.keyboard(CTRL_ENTER);
    await waitFor(() => expect(rows()[1]).toHaveFocus());
    await user.keyboard("{Enter}");
    await user.type(input("생년월일"), "19550302");
    await user.clear(input("전화번호"));
    await user.type(input("전화번호"), "010-0000-0004");
    await user.click(side().getByRole("button", { name: "나머지 칸 펼치기(상태·구분·분류·비고)" }));
    await user.type(input("보조 전화번호"), "02-000-0005");
    await user.click(side().getByRole("button", { name: "고치기 끝" }));
    await user.click(side().getByRole("button", { name: "적는 곳으로" }));
    await screen.findByRole("complementary", { name: "고객 추가" });
    expect(input("생년월일")).toHaveValue("19550302");
    expect(side().queryByText("생년월일을 적어 주세요.")).not.toBeInTheDocument();
    expect(side().queryByText("0으로 시작하는 전화번호를 적어 주세요.")).not.toBeInTheDocument();
    expect(input("보조 전화번호")).toHaveValue("02-000-0005");

    // 고치지 않고 다녀온 칸의 오류는 그대로다
    await user.clear(input("생년월일"));
    await user.keyboard(ALT_ENTER);
    await user.keyboard(CTRL_ENTER);
    await user.click(await side().findByRole("button", { name: "적는 곳으로" }));
    expect(await side().findByText("생년월일을 적어 주세요.")).toBeInTheDocument();
  });

  it("점검에서 잇달아 빼도 되돌리기 알림은 마지막에 뺀 분 하나뿐이고, 되돌리면 그 앞에 뺀 분이 이어서 나온다", async () => {
    routes();
    const { user } = await open();
    for (const n of ["서가온", "서나온", "서다온"]) {
      await user.keyboard(`${n}{Enter}1955-03-02`);
      await user.keyboard(ALT_ENTER);
    }
    await user.keyboard(CTRL_ENTER);
    await waitFor(() => expect(rows()).toHaveLength(3));
    await user.click(screen.getByRole("button", { name: "서가온 빼기" }));
    await user.click(screen.getByRole("button", { name: "서나온 빼기" }));
    const undo = () => screen.getAllByRole("button", { name: "되돌리기" }).filter((b) => b.closest("[data-sonner-toast]")!.getAttribute("data-removed") !== "true");
    expect(undo()).toHaveLength(1);
    expect(undo()[0]!.closest("[data-sonner-toast]")).toHaveTextContent("‘서나온’을 뺐어요.");
    await user.click(undo()[0]!);
    expect(rows().map((r) => r.querySelector("b")!.textContent)).toEqual(["서나온", "서다온"]);
    await waitFor(() => expect(undo()[0]!.closest("[data-sonner-toast]")).toHaveTextContent("‘서가온’을 뺐어요."));
    await user.click(undo()[0]!);
    expect(rows().map((r) => r.querySelector("b")!.textContent)).toEqual(["서가온", "서나온", "서다온"]);
  });

  it("점검 줄에는 보조 전화번호만 적었어도 그 번호가 보인다", async () => {
    routes();
    const { user } = await open();
    await user.keyboard("서다온{Enter}1955-03-02");
    await user.click(side().getByRole("button", { name: "전화번호 추가" }));
    await user.type(await side().findByLabelText("보조 전화번호"), "010-0000-9999");
    await user.keyboard(ALT_ENTER + CTRL_ENTER);
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]).toHaveTextContent("010-0000-9999");
    expect(rows()[0]).not.toHaveTextContent("전화번호 없음");
  });

  it("점검에서 모두 뺐으면 버릴지 묻지 않고 닫힌다", async () => {
    routes();
    const { user, router } = await open();
    await user.keyboard("한가람{Enter}19520403");
    await user.keyboard(ALT_ENTER);
    await user.keyboard("서다온{Enter}19550302");
    await user.keyboard(CTRL_ENTER);
    await screen.findByRole("list", { name: "점검할 고객" });
    for (const who of ["한가람", "서다온"]) await user.click(side().getByRole("button", { name: `${who} 빼기` }));
    expect(await side().findByText("점검할 고객이 없어요.")).toBeInTheDocument();
    await user.click(side().getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/customers"));
  });
});
