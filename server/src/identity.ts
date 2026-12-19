import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { IdentityMode } from "./config.js";
import { HttpError } from "./errors.js";
import { isLoopback, isTailnetIp, lastForwardedFor, normalizeIp } from "./net.js";
import type { WhoIs } from "./tailscale/whois.js";

/** 요청을 보낸 사람과 기기. 매 요청마다 Tailscale로 확인한다. */
export interface Identity {
  login: string;
  displayName: string;
  ip: string;
  node: { id: string; name: string; os: string };
}

declare module "express-serve-static-core" {
  interface Request {
    identity?: Identity;
  }
}

export const LOGIN_HEADER = "tailscale-user-login";

export function normalizeLogin(login: string): string {
  return login.trim().toLowerCase();
}

export interface IdentityOptions {
  mode: IdentityMode;
  whois: WhoIs;
  /** 테스트용. 기본은 소켓의 상대 주소. */
  remoteAddressOf?: (req: Request) => string | undefined;
}

/**
 * 접속한 기기의 tailnet IP를 구한다.
 * - serve: 요청은 127.0.0.1의 Serve에서만 와야 하고, Serve가 붙인 X-Forwarded-For 마지막 항목을 쓴다.
 * - direct: 앱이 tailnet IP에서 직접 들으므로 소켓 상대 주소가 곧 기기 주소다.
 */
export function clientTailnetIp(mode: IdentityMode, remote: string | undefined, forwardedFor: string | string[] | undefined): string {
  const peer = normalizeIp(remote);
  if (mode === "serve") {
    if (!isLoopback(peer)) {
      throw new HttpError(403, "NOT_VIA_SERVE", "tailscale serve 주소로 접속하세요.");
    }
    const ip = lastForwardedFor(forwardedFor);
    if (!ip) {
      throw new HttpError(401, "NO_CLIENT_IP", "접속한 기기의 주소를 알 수 없어요. 서버 설정(IDENTITY_MODE)을 확인하세요.");
    }
    if (!isTailnetIp(ip)) throw new HttpError(403, "NOT_TAILNET", "Tailscale로 접속한 기기만 쓸 수 있어요.");
    return ip;
  }
  if (!isTailnetIp(peer)) throw new HttpError(403, "NOT_TAILNET", "Tailscale로 접속한 기기만 쓸 수 있어요.");
  return peer;
}

export function identityMiddleware(opts: IdentityOptions): RequestHandler {
  const remoteOf = opts.remoteAddressOf ?? ((req: Request) => req.socket.remoteAddress);
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const headerLogin = req.get(LOGIN_HEADER)?.trim() ?? "";
      if (opts.mode === "serve" && !headerLogin) {
        // 태그 달린 기기나 Serve를 거치지 않은 요청에는 이 헤더가 없다.
        throw new HttpError(401, "NO_IDENTITY", "Tailscale 계정으로 로그인한 기기에서 접속하세요.");
      }

      const ip = clientTailnetIp(opts.mode, remoteOf(req), req.headers["x-forwarded-for"]);
      const who = await opts.whois.lookup(ip);
      if (!who) throw new HttpError(403, "UNKNOWN_DEVICE", "tailnet에서 이 기기를 찾지 못했어요.");
      if (who.tags.length > 0) {
        throw new HttpError(403, "TAGGED_DEVICE", "태그가 붙은 기기에서는 쓸 수 없어요. 개인 계정으로 로그인한 기기에서 접속하세요.");
      }
      if (who.login.includes(":")) {
        // 메인 PC 전용 직원의 계정 이름('main-pc:<id>')과 겹치지 않게 한다. 실제 Tailscale 로그인에는 ':'가 없다.
        throw new HttpError(403, "BAD_LOGIN", "이 Tailscale 계정 이름으로는 쓸 수 없어요.");
      }
      if (opts.mode === "serve" && normalizeLogin(who.login) !== normalizeLogin(headerLogin)) {
        throw new HttpError(403, "IDENTITY_MISMATCH", "로그인 계정과 기기 주인이 달라요.");
      }

      req.identity = {
        // Tailscale 로그인 이름은 대소문자를 가리지 않는다. 저장·비교는 소문자로 한다.
        login: normalizeLogin(who.login),
        displayName: who.displayName,
        ip,
        node: { id: who.nodeId, name: who.nodeName, os: who.os },
      };
      next();
    } catch (err) {
      next(err);
    }
  };
}
