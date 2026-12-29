import type { ActiveMe, Me, ThisPc } from "../api/me";

/** 가짜 데이터만. */
export const thisPc = (over: Partial<ThisPc> = {}): ThisPc => ({ id: 1, kind: "shared", name: "창구 1번 PC", ...over });

export const me = (over: Partial<ActiveMe> = {}): ActiveMe => ({
  state: "ok",
  user: { id: 1, displayName: "김관리", role: "manager", status: "active" },
  device: thisPc(),
  pin: { id: 17, mustChange: false, idleMs: 600_000 },
  ...over,
});

/** 아직 직원을 고르지 않은 PC. */
export const beforePin = (device: Partial<ThisPc> = {}): Me => ({ state: "pin_required", user: null, device: thisPc(device), pin: null });
