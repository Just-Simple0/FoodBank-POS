import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CustomerDetail, CustomerPage, CustomerView, ImportPreview } from "../../api/customers";
import { writeSheet } from "../../lib/xlsx";
import { mockFetch } from "../../test/fetchMock";
import { me } from "../../test/fixtures";
import { renderApp } from "../../test/render";

// 모두 지어낸 가짜 데이터.
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const cust = (over: Partial<CustomerView> = {}): CustomerView => ({
  id: 7,
  name: "김하늘",
  birth: "1948-03-12",
  gender: "여",
  status: "지원",
  region1: "가나동",
  address: "",
  phonePrimary: "01000000001",
  phoneSecondary: null,
  userType: "차상위계층",
  category: "",
  note: "휠체어",
  lastVisit: "2026-12-02",
  ...over,
});
const page = (customers: CustomerView[], total = customers.length): CustomerPage => ({ customers, total, page: 1, pageSize: 50 });
const detail = (over: Partial<CustomerDetail> = {}): CustomerDetail => ({ ...cust(), version: "v1", ...over });

/** 알림은 앞 시험의 것이 남아 있을 수 있어 하나 이상 보이면 된다. */
async function toastShown(text: string) {
  expect((await screen.findAllByText(text)).length).toBeGreaterThan(0);
}

const staffMe = () =>
  me({ user: { id: 2, login: "lee.staff@example.com", displayName: "이사무", role: "staff", status: "active", pinSet: false, mainPcOnly: false } });

function routes(extra: Parameters<typeof mockFetch>[0] = {}, who = me()) {
  return mockFetch({
    "GET /api/me": () => ({ body: who }),
    "GET /api/admin/summary": () => ({ body: { pendingUsers: 0, pendingApprovals: 0, openNotifications: 0 } }),
    "GET /api/customers": () => ({ body: page([cust(), cust({ id: 8, name: "이바다", status: "중단", gender: null, phonePrimary: null, lastVisit: null })], 2) }),
    ...extra,
  });
}

describe("고객 목록", () => {
  it("책임자는 상태·이용자구분까지 보고, 상태로 거르면 주소와 요청이 바뀐다", async () => {
    const user = userEvent.setup();
    const { calls } = routes({
      "GET /api/customers?status=%EC%A4%91%EB%8B%A8": () => ({ body: page([cust({ id: 8, name: "이바다", status: "중단" })]) }),
    });
    const { router } = renderApp("/customers");
    const table = await screen.findByRole("table", { name: "고객 목록" });
    expect(within(table).getByRole("columnheader", { name: /상태/ })).toBeInTheDocument();
    expect(await within(table).findAllByText("차상위계층")).toHaveLength(2);
    expect(within(table).getByText("010-0000-0001")).toBeInTheDocument();
    expect(within(table).getByText("2026. 12. 2.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "중단" }));
    await waitFor(() => expect(router.state.location.search).toBe("?status=%EC%A4%91%EB%8B%A8"));
    await waitFor(() => expect(within(table).queryByText("김하늘")).not.toBeInTheDocument());
    expect(calls.some((c) => c.url === "/api/customers?status=%EC%A4%91%EB%8B%A8")).toBe(true);
  });

  it("담당자는 상태 거르기와 숨기는 칸이 없다", async () => {
    routes({ "GET /api/customers": () => ({ body: page([cust({ status: undefined, userType: undefined, category: undefined })]) }) }, staffMe());
    renderApp("/customers");
    const table = await screen.findByRole("table", { name: "고객 목록" });
    expect(within(table).queryByRole("columnheader", { name: /상태/ })).not.toBeInTheDocument();
    expect(within(table).queryByRole("columnheader", { name: /이용자구분/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "상태로 거르기" })).not.toBeInTheDocument();
  });

  it("검색어는 잠깐 멈춘 뒤 찾고, 쪽 이동·정렬은 서버에 묻는다", async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 50 }, (_, i) => cust({ id: i + 1, name: `가${i}` }));
    const { calls } = routes({
      "GET /api/customers": () => ({ body: page(many, 120) }),
      "GET /api/customers?page=2": () => ({ body: { ...page([cust({ id: 99, name: "둘째쪽" })], 120), page: 2 } }),
      "GET /api/customers?sort=lastVisit&dir=desc": () => ({ body: page([cust({ name: "최근순" })]) }),
      "GET /api/customers?q=0001&sort=lastVisit&dir=desc": () => ({ body: page([cust({ name: "찾은 고객" })]) }),
    });
    const { router } = renderApp("/customers");
    await screen.findByText("가0");
    expect(screen.getByRole("navigation", { name: "쪽 이동" })).toHaveTextContent("모두 120명 중 1–50");
    expect(screen.getByRole("button", { name: "1쪽" })).toHaveAttribute("aria-current", "page");

    await user.click(screen.getByRole("button", { name: "2쪽" }));
    expect(await screen.findByText("둘째쪽")).toBeInTheDocument();
    expect(router.state.location.search).toBe("?page=2");

    await user.click(screen.getByRole("button", { name: /최근 방문/ }));
    expect(await screen.findByText("최근순")).toBeInTheDocument();
    expect(router.state.location.search).toBe("?sort=lastVisit&dir=desc");

    await user.type(screen.getByRole("searchbox", { name: "고객 찾기" }), "0001");
    expect(await screen.findByText("찾은 고객")).toBeInTheDocument();
    // 정렬은 첫 쪽부터, 검색어마다 요청하지 않는다
    expect(calls.filter((c) => c.url.startsWith("/api/customers?q=")).map((c) => c.url)).toEqual(["/api/customers?q=0001&sort=lastVisit&dir=desc"]);
    expect(router.state.location.search).toBe("?q=0001&sort=lastVisit&dir=desc");
  });
});

describe("내보내기", () => {
  it("검색칸에 적자마자 내보내도 적은 검색어로 내보낸다", async () => {
    const user = userEvent.setup();
    URL.createObjectURL = vi.fn(() => "blob:test");
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const { calls } = routes({
      [`GET /api/customers/export?q=${encodeURIComponent("김하")}`]: () => ({ body: { customers: [cust()] } }),
    });
    const { router } = renderApp("/customers");
    await screen.findByText("김하늘");
    await user.type(screen.getByRole("searchbox", { name: "고객 찾기" }), "김하");
    await user.click(screen.getByRole("button", { name: "내보내기" }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(calls.filter((c) => c.url.startsWith("/api/customers/export")).map((c) => decodeURIComponent(c.url))).toEqual(["/api/customers/export?q=김하"]);
    // 목록도 같은 검색어로 맞춘다
    expect(decodeURIComponent(router.state.location.search)).toBe("?q=김하");
  });
});

describe("고객 추가·고치기", () => {
  it("생년월일을 확인하고, 책임자는 바로 추가한다", async () => {
    const user = userEvent.setup();
    const { calls } = routes({ "POST /api/customers": () => ({ status: 201, body: { customer: { id: 9 } } }) });
    renderApp("/customers");
    await screen.findByText("김하늘");
    await user.click(screen.getByRole("button", { name: "고객 추가" }));
    const dialog = await screen.findByRole("dialog", { name: "고객 추가" });
    await user.type(within(dialog).getByLabelText("이름"), "박구름");
    await user.type(within(dialog).getByLabelText(/생년월일/), "480312");
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    expect(await within(dialog).findByText(/네 자리 연도/)).toBeInTheDocument();
    expect(calls.some((c) => c.init?.method === "POST")).toBe(false);

    await user.clear(within(dialog).getByLabelText(/생년월일/));
    await user.type(within(dialog).getByLabelText(/생년월일/), "19480312");
    await user.type(within(dialog).getByLabelText("전화번호"), "010-0000-0002");
    await user.click(within(dialog).getByRole("radio", { name: "여" }));
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    await toastShown("고객을 추가했어요.");
    const post = calls.find((c) => c.init?.method === "POST")!;
    expect(JSON.parse(String(post.init!.body))).toEqual({
      customer: {
        name: "박구름",
        birth: "1948-03-12",
        gender: "여",
        status: "지원",
        region1: "",
        address: "",
        phonePrimary: "01000000002",
        phoneSecondary: null,
        userType: "",
        category: "",
        note: "",
      },
      allowDuplicate: false,
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("이름·생년월일이 같으면 묻고, 다른 분이면 그대로 저장한다", async () => {
    const user = userEvent.setup();
    let n = 0;
    const { calls } = routes({
      "POST /api/customers": () =>
        ++n === 1
          ? { status: 409, body: { error: "DUPLICATE", message: "같은 고객이 있어요.", details: { customerIds: [7] } } }
          : { status: 201, body: { customer: { id: 9 } } },
    });
    renderApp("/customers");
    await screen.findByText("김하늘");
    await user.click(screen.getByRole("button", { name: "고객 추가" }));
    const dialog = await screen.findByRole("dialog", { name: "고객 추가" });
    await user.type(within(dialog).getByLabelText("이름"), "김하늘");
    await user.type(within(dialog).getByLabelText(/생년월일/), "1948-03-12");
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    expect(await within(dialog).findByText("이름과 생년월일이 같은 고객이 이미 있어요.")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "다른 분이라 그대로 저장" }));
    await toastShown("고객을 추가했어요.");
    const posts = calls.filter((c) => c.init?.method === "POST").map((c) => JSON.parse(String(c.init!.body)).allowDuplicate);
    expect(posts).toEqual([false, true]);
  });

  it("중복 안내 뒤 값을 고치면 안내를 지우고, 다시 저장할 때 고친 값으로 확인한다", async () => {
    const user = userEvent.setup();
    let n = 0;
    const { calls } = routes({
      "POST /api/customers": () =>
        ++n <= 2
          ? { status: 409, body: { error: "DUPLICATE", message: "같은 고객이 있어요.", details: { customerIds: [7] } } }
          : { status: 201, body: { customer: { id: 9 } } },
    });
    renderApp("/customers");
    await screen.findByText("김하늘");
    await user.click(screen.getByRole("button", { name: "고객 추가" }));
    const dialog = await screen.findByRole("dialog", { name: "고객 추가" });
    await user.type(within(dialog).getByLabelText("이름"), "김하늘");
    await user.type(within(dialog).getByLabelText(/생년월일/), "1948-03-12");
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    expect(await within(dialog).findByText("이름과 생년월일이 같은 고객이 이미 있어요.")).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText("전화번호"), "010-0000-0004");
    expect(within(dialog).queryByRole("button", { name: "다른 분이라 그대로 저장" })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    await user.click(await within(dialog).findByRole("button", { name: "다른 분이라 그대로 저장" }));
    await toastShown("고객을 추가했어요.");
    const posts = calls.filter((c) => c.init?.method === "POST").map((c) => JSON.parse(String(c.init!.body)));
    expect(posts.map((p) => [p.customer.phonePrimary, p.allowDuplicate])).toEqual([
      [null, false],
      ["01000000004", false],
      ["01000000004", true],
    ]);
  });

  it("저장하는 동안은 입력을 받지 않아, 늦게 온 중복 안내가 보이는 값과 어긋나지 않는다", async () => {
    const user = userEvent.setup();
    let answer = (_: { status: number; body: unknown }) => {};
    let n = 0;
    const { calls } = routes({
      "POST /api/customers": () =>
        ++n === 1
          ? new Promise((res) => (answer = res))
          : { status: 201, body: { customer: { id: 9 } } },
    });
    renderApp("/customers");
    await screen.findByText("김하늘");
    await user.click(screen.getByRole("button", { name: "고객 추가" }));
    const dialog = await screen.findByRole("dialog", { name: "고객 추가" });
    await user.type(within(dialog).getByLabelText("이름"), "김하늘");
    await user.type(within(dialog).getByLabelText(/생년월일/), "1948-03-12");
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    await waitFor(() => expect(n).toBe(1));
    // 답을 기다리는 동안 고친 것은 들어가지 않는다
    await user.type(within(dialog).getByLabelText("전화번호"), "010-0000-0004");
    expect(within(dialog).getByLabelText("전화번호")).toHaveValue("");
    answer({ status: 409, body: { error: "DUPLICATE", message: "같은 고객이 있어요.", details: { customerIds: [7] } } });
    await user.click(await within(dialog).findByRole("button", { name: "다른 분이라 그대로 저장" }));
    await toastShown("고객을 추가했어요.");
    const posts = calls.filter((c) => c.init?.method === "POST").map((c) => JSON.parse(String(c.init!.body)));
    expect(posts.map((p) => p.customer.phonePrimary)).toEqual([null, null]);
  });

  it("담당자의 고치기는 승인 요청이 되고, 그사이 바뀌었으면 새로 불러오게 한다", async () => {
    const user = userEvent.setup();
    let version = "v1";
    let n = 0;
    const { calls } = routes(
      {
        "GET /api/customers": () => ({ body: page([cust({ status: undefined, userType: undefined, category: undefined })]) }),
        "GET /api/customers/7": () => ({ body: { customer: detail({ status: undefined, userType: undefined, category: undefined, version }) } }),
        "PATCH /api/customers/7": () => {
          if (++n === 1) {
            version = "v2";
            return { status: 409, body: { error: "STALE", message: "먼저 고쳤어요." } };
          }
          return { status: 202, body: { approval: { id: 3 } } };
        },
      },
      staffMe(),
    );
    renderApp("/customers");
    await user.click(await screen.findByRole("button", { name: "김하늘" }));
    const dialog = await screen.findByRole("dialog", { name: "고객 정보" });
    expect(within(dialog).queryByRole("radiogroup", { name: "상태" })).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText("이용자구분")).not.toBeInTheDocument();
    const region = await within(dialog).findByLabelText("행정구역");
    await user.clear(region);
    await user.type(region, "새동");
    await user.click(within(dialog).getByRole("button", { name: "승인 요청" }));
    expect(await within(dialog).findByText("다른 자리에서 이 고객을 먼저 고쳤어요.")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "새 정보 불러오기" }));
    await waitFor(() => expect(within(dialog).getByLabelText("행정구역")).toHaveValue("가나동"));
    // 불러온 뒤 다음 화면 그리기 때 초점이 이름 칸으로 간다. 그 전에 적기 시작하면 글자가 이름 칸으로 갈 수 있다.
    await waitFor(() => expect(within(dialog).getByLabelText(/^이름/)).toHaveFocus());
    await user.clear(within(dialog).getByLabelText("행정구역"));
    await user.type(within(dialog).getByLabelText("행정구역"), "새동");
    await user.click(within(dialog).getByRole("button", { name: "승인 요청" }));
    await toastShown("승인 요청을 보냈어요. 책임자가 승인하면 반영돼요.");
    const patches = calls.filter((c) => c.init?.method === "PATCH").map((c) => JSON.parse(String(c.init!.body)));
    expect(patches.map((p) => [p.version, p.customer.region1])).toEqual([
      ["v1", "새동"],
      ["v2", "새동"],
    ]);
  });

  it("창을 연 동안 고객 정보를 다시 받아 와도 고친 내용을 덮지 않고, 불러온 판으로 저장한다", async () => {
    const user = userEvent.setup();
    let version = "v1";
    const { calls } = routes({
      "GET /api/customers/7": () => ({ body: { customer: detail({ version, region1: version === "v1" ? "가나동" : "남의동" }) } }),
      "PATCH /api/customers/7": () => ({ status: 409, body: { error: "STALE", message: "먼저 고쳤어요." } }),
    });
    const { qc } = renderApp("/customers");
    await user.click(await screen.findByRole("button", { name: "김하늘" }));
    const dialog = await screen.findByRole("dialog", { name: "고객 정보" });
    const note = await within(dialog).findByLabelText("비고");
    await user.type(note, " 추가");
    version = "v2";
    await qc.refetchQueries({ queryKey: ["customers"] });
    await waitFor(() => expect(calls.filter((c) => c.url === "/api/customers/7").length).toBeGreaterThan(1));
    expect(within(dialog).getByLabelText("비고")).toHaveValue("휠체어 추가");
    expect(within(dialog).getByLabelText("행정구역")).toHaveValue("가나동");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect(await within(dialog).findByText("다른 자리에서 이 고객을 먼저 고쳤어요.")).toBeInTheDocument();
    const patch = JSON.parse(String(calls.find((c) => c.init?.method === "PATCH")!.init!.body));
    expect(patch.version).toBe("v1");
  });

  it("다시 열면 남아 있던 옛 정보가 아니라 새로 받은 정보로 채운다", async () => {
    const user = userEvent.setup();
    let version = "v1";
    let release = () => {};
    const { calls } = routes({
      "GET /api/customers/7": async () => {
        if (version === "v2") await new Promise<void>((res) => (release = res));
        return { body: { customer: detail({ version, region1: version === "v1" ? "가나동" : "남의동" }) } };
      },
      "PATCH /api/customers/7": () => ({ body: { customer: detail({ version: "v3" }) } }),
    });
    renderApp("/customers");
    await user.click(await screen.findByRole("button", { name: "김하늘" }));
    let dialog = await screen.findByRole("dialog", { name: "고객 정보" });
    await within(dialog).findByLabelText("행정구역");
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    // 그사이 다른 자리에서 고쳤고, 다시 받아 오는 데 시간이 걸린다
    version = "v2";
    await user.click(screen.getByRole("button", { name: "김하늘" }));
    dialog = await screen.findByRole("dialog", { name: "고객 정보" });
    expect(within(dialog).getByText("불러오는 중…")).toBeInTheDocument();
    expect(within(dialog).queryByLabelText("행정구역")).not.toBeInTheDocument();
    release();
    expect(await within(dialog).findByLabelText("행정구역")).toHaveValue("남의동");
    await user.type(within(dialog).getByLabelText("비고"), " 추가");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await toastShown("고객 정보를 저장했어요.");
    const patch = JSON.parse(String(calls.find((c) => c.init?.method === "PATCH")!.init!.body));
    expect(patch.version).toBe("v2");
  });

  it("다시 열 때 받아 오기가 실패하면 옛 정보로 채우지 않고, 다시 받은 정보로 저장한다", async () => {
    const user = userEvent.setup();
    let version = "v1";
    let fail = false;
    const { calls } = routes({
      "GET /api/customers/7": () =>
        fail
          ? { status: 500, body: { error: "INTERNAL", message: "잠시 뒤 다시 시도하세요." } }
          : { body: { customer: detail({ version, region1: version === "v1" ? "가나동" : "남의동" }) } },
      "PATCH /api/customers/7": () => ({ body: { customer: detail({ version: "v3" }) } }),
    });
    const { qc } = renderApp("/customers");
    await user.click(await screen.findByRole("button", { name: "김하늘" }));
    let dialog = await screen.findByRole("dialog", { name: "고객 정보" });
    await within(dialog).findByLabelText("행정구역");
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    version = "v2";
    fail = true;
    await user.click(screen.getByRole("button", { name: "김하늘" }));
    dialog = await screen.findByRole("dialog", { name: "고객 정보" });
    expect(await within(dialog).findByText("잠시 뒤 다시 시도하세요.")).toBeInTheDocument();
    expect(within(dialog).queryByLabelText("행정구역")).not.toBeInTheDocument();
    fail = false;
    await qc.refetchQueries({ queryKey: ["customers"] });
    expect(await within(dialog).findByLabelText("행정구역")).toHaveValue("남의동");
    await user.type(within(dialog).getByLabelText("비고"), " 추가");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await toastShown("고객 정보를 저장했어요.");
    const patch = calls.find((c) => c.init?.method === "PATCH")!;
    expect(JSON.parse(String(patch.init!.body)).version).toBe("v2");
  });

  it("생년월일이 없는 옛 고객도 열고, 주민번호는 적지 못하게 한다", async () => {
    const user = userEvent.setup();
    routes({ "GET /api/customers/7": () => ({ body: { customer: detail({ birth: null }) } }) });
    renderApp("/customers");
    await user.click(await screen.findByRole("button", { name: "김하늘" }));
    const dialog = await screen.findByRole("dialog", { name: "고객 정보" });
    await user.clear(await within(dialog).findByLabelText("비고"));
    await user.type(within(dialog).getByLabelText("비고"), "480312-2000000");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect(await within(dialog).findByText("생년월일을 적어 주세요.")).toBeInTheDocument();
    expect(within(dialog).getByText("주민등록번호는 적지 않아요.")).toBeInTheDocument();
  });

  it("고친 내용이 있으면 닫기 전에 묻는다", async () => {
    const user = userEvent.setup();
    routes({ "GET /api/customers/7": () => ({ body: { customer: detail() } }) });
    renderApp("/customers");
    await user.click(await screen.findByRole("button", { name: "김하늘" }));
    const dialog = await screen.findByRole("dialog", { name: "고객 정보" });
    await user.type(await within(dialog).findByLabelText("비고"), " 추가");
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    const ask = await screen.findByRole("alertdialog", { name: "고친 내용을 버릴까요?" });
    await user.click(within(ask).getByRole("button", { name: "계속 고치기" }));
    expect(screen.getByRole("dialog", { name: "고객 정보" })).toBeInTheDocument();
  });

  it("책임자는 확인 뒤 지운다", async () => {
    const user = userEvent.setup();
    const { calls } = routes({
      "GET /api/customers/7": () => ({ body: { customer: detail() } }),
      "POST /api/customers/7/delete": () => ({ body: { deleted: 7 } }),
    });
    renderApp("/customers");
    await user.click(await screen.findByRole("button", { name: "김하늘" }));
    const dialog = await screen.findByRole("dialog", { name: "고객 정보" });
    await user.click(await within(dialog).findByRole("button", { name: "고객 지우기" }));
    const ask = await screen.findByRole("alertdialog", { name: "김하늘 고객을 지울까요?" });
    await user.click(within(ask).getByRole("button", { name: "고객 지우기" }));
    expect(await screen.findByText("고객을 지웠어요.")).toBeInTheDocument();
    expect(JSON.parse(String(calls.find((c) => c.url === "/api/customers/7/delete")!.init!.body))).toEqual({ version: "v1" });
  });
});

describe("엑셀 올리기", () => {
  it("파일을 읽어 미리 보고, 확인한 결과로 반영한다", async () => {
    const user = userEvent.setup();
    let release = () => {};
    const committed = new Promise<void>((res) => (release = res));
    const preview: ImportPreview = {
      summary: { total: 2, new: 1, update: 0, same: 0, error: 1, stop: 0, digest: "d1" },
      rows: [
        { row: 2, action: "new", values: { name: "박구름", birth: "1950-07-01", gender: "여", status: "지원", region1: "다라동" }, errors: [], warnings: [] },
        { row: 3, action: "error", values: {}, errors: ["생년월일을 읽지 못했어요(예: 1948-03-12)."], warnings: [] },
      ],
      stop: [],
    };
    const { calls } = routes({
      "POST /api/customers/import/preview": () => ({ body: preview }),
      "POST /api/customers/import": async () => {
        await committed;
        return { body: { result: { created: 1, updated: 0, stopped: 0 } } };
      },
    });
    renderApp("/customers");
    await screen.findByText("김하늘");
    await user.click(screen.getByRole("button", { name: "엑셀 올리기" }));
    const dialog = await screen.findByRole("dialog", { name: "엑셀로 고객 올리기" });
    await user.click(within(dialog).getByRole("radio", { name: /^모두 지원으로파일/ }));

    const bytes = writeSheet({
      sheetName: "명단",
      header: ["성명", "주민번호", "행정동", "핸드폰"],
      rows: [
        ["박구름", "500701-2", "다라동", "010-0000-0002"],
        ["최별", "", "", ""],
      ],
    });
    const file = new File([bytes as BlobPart], "명단.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    await user.upload(dialog.querySelector('input[type="file"]') as HTMLInputElement, file);

    expect(await within(dialog).findByRole("table", { name: "새 고객" })).toBeInTheDocument();
    expect(within(dialog).getByText("생년월일을 읽지 못했어요(예: 1948-03-12).")).toBeInTheDocument();
    const sent = JSON.parse(String(calls.find((c) => c.url === "/api/customers/import/preview")!.init!.body));
    expect(sent.mode).toBe("all-support");
    expect(sent.rows[0]).toMatchObject({ row: 2, name: "박구름", birth: "1950-07-01", gender: "여", mobile: "010-0000-0002" });
    expect(JSON.stringify(sent)).not.toContain("500701");

    await user.click(within(dialog).getByRole("button", { name: "1명 반영하기" }));
    // 반영 중에는 다른 파일을 고를 수 없다
    expect(within(dialog).getByRole("button", { name: "다른 파일 고르기" })).toBeDisabled();
    release();
    await toastShown("새 고객 1명, 고친 고객 0명을 반영했어요.");
    const commit = JSON.parse(String(calls.find((c) => c.url === "/api/customers/import")!.init!.body));
    expect(commit.expected).toEqual(preview.summary);
    expect(commit.mode).toBe("all-support");
  });

  it("xlsx가 아니면 창 안에서 알려 준다", async () => {
    const user = userEvent.setup();
    routes();
    renderApp("/customers");
    await screen.findByText("김하늘");
    await user.click(screen.getByRole("button", { name: "엑셀 올리기" }));
    const dialog = await screen.findByRole("dialog", { name: "엑셀로 고객 올리기" });
    const file = new File([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])], "옛파일.xlsx");
    await user.upload(dialog.querySelector('input[type="file"]') as HTMLInputElement, file);
    expect(await within(dialog).findByText(/\.xlsx 파일만 올릴 수 있어요/)).toBeInTheDocument();
  });
});
