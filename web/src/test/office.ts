import { screen, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import type { Me, PinStaff } from "../api/me";
import { beforePin, me, thisPc } from "./fixtures";
import { mockFetch } from "./fetchMock";

/** 가짜 사무실 PC: 직원을 고르고 PIN을 넣는다. 모두 지어낸 자료. */
export const OFFICE_STAFF: PinStaff[] = [
  { id: 2, name: "이사무", role: "staff", locked: false },
  { id: 3, name: "박관리", role: "manager", locked: false },
  { id: 4, name: "정도움", role: "staff", locked: false },
  { id: 5, name: "한보탬", role: "staff", locked: false },
  { id: 6, name: "오나눔", role: "staff", locked: false },
];
const MIN = 60_000;
const officePc = thisPc({ id: 7, name: "창구 1번 PC" });

export function office(routes: Parameters<typeof mockFetch>[0] = {}, start: number | null = 2) {
  let session = 30;
  const pc = {
    staff: OFFICE_STAFF,
    /** 이 PC를 중지한 횟수. */
    epoch: 0,
    /** 지금 서버가 아는 상태. */
    me: null as unknown as Me,
    door: (): Me => beforePin({ ...officePc, epoch: pc.epoch }),
    as(id: number): Me {
      const s = pc.staff.find((x) => x.id === id)!;
      return me({
        user: { id, displayName: s.name, role: s.role, status: "active" },
        device: { ...officePc, epoch: pc.epoch },
        pin: { id: ++session, mustChange: false, idleMs: s.role === "manager" ? 5 * MIN : 10 * MIN },
      });
    },
  };
  pc.me = start === null ? pc.door() : pc.as(start);
  const { calls } = mockFetch({
    "GET /api/me": () => ({ body: pc.me }),
    "GET /api/pin/staff": () => ({ body: { staff: pc.staff } }),
    "GET /api/admin/summary": () => ({ body: { pendingApprovals: 0, openNotifications: 0 } }),
    "POST /api/pin/activity": () => ({ body: { ok: true } }),
    "POST /api/pin/lock": () => {
      pc.me = pc.door();
      return { body: { ok: true } };
    },
    "POST /api/pin/login": (init) => {
      pc.me = pc.as(JSON.parse(String(init?.body)).userId as number);
      return { body: { ok: true, sessionId: pc.me.pin!.id } };
    },
    ...routes,
  });
  const count = (key: string) => calls.filter((c) => `${c.init?.method ?? "GET"} ${c.url}` === key).length;
  return { pc, calls, count };
}

export const lockNow = async (u: UserEvent) => {
  // 창이 떠 있으면 옆 줄은 화면 읽기에서 가려진다. 그래도 저절로 잠길 수는 있어 단추를 바로 누른다.
  await u.click(document.querySelector<HTMLElement>('[data-part="lock"]')!);
  await screen.findByRole("heading", { name: "누가 쓰나요?" });
};
export const enterAs = async (u: UserEvent, name: string) => {
  await u.click(within(await screen.findByRole("list", { name: "직원 목록" })).getByRole("button", { name: new RegExp(name) }));
  await u.type(screen.getByLabelText("PIN"), "482913{Enter}");
  await screen.findByRole("navigation", { name: "메뉴", hidden: true });
};
