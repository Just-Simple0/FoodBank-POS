import type { IncomingMessage } from "node:http";
import type { Response } from "express";
import { DEVICE_SESSION_MS } from "./device-key.js";

/**
 * 쿠키 이름. 두 포트가 서로 다른 이름을 써서 한쪽 쿠키가 다른 쪽에서 통하지 않는다(PIN 세션은 연 기기까지 맞아야 한다).
 * __Host-: HTTPS·이 주소에서만, 다른 하위 주소가 덮어쓸 수 없다. 메인 PC는 http라 이 머리말과 Secure를 쓸 수 없다.
 */
export const cookieNames = { device: "__Host-pos_device", pin: { local: "pos_pin_local", public: "__Host-pos_pin" } } as const;

export function readCookie(req: Pick<IncomingMessage, "headers">, name: string): string | null {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq >= 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim() || null;
  }
  return null;
}

/** 자바스크립트로 읽을 수 없고, 다른 사이트에서 온 요청에는 붙지 않는 쿠키. maxAgeMs가 없으면 브라우저를 닫을 때 사라진다. */
export function setCookie(res: Response, name: string, value: string, maxAgeMs?: number): void {
  const secure = name.startsWith("__Host-") ? "; Secure" : "";
  const age = maxAgeMs === undefined ? "" : `; Max-Age=${Math.floor(maxAgeMs / 1000)}`;
  res.append("Set-Cookie", `${name}=${value}; Path=/${age}${secure}; HttpOnly; SameSite=Strict`);
}

export const setDeviceCookie = (res: Response, value: string) => setCookie(res, cookieNames.device, value, DEVICE_SESSION_MS);
