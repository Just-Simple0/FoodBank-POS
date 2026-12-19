import type { Device, Me } from "../api/me";

/** 가짜 데이터만. */
export const device = (over: Partial<Device> = {}): Device => ({
  id: 1,
  name: "office-desk-1",
  os: "windows",
  status: "active",
  firstSeen: "2026-11-01T00:00:00.000Z",
  lastSeen: "2026-12-16T01:00:00.000Z",
  revokedAt: null,
  blocked: false,
  ...over,
});

export const me = (over: Partial<Me> = {}): Me => ({
  state: "ok",
  user: { id: 1, login: "kim.manager@example.com", displayName: "김관리", role: "manager", status: "active", pinSet: false, mainPcOnly: false },
  device: device(),
  shared: false,
  pin: null,
  maxDevices: 3,
  ...over,
});
