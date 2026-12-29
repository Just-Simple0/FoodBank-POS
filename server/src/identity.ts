import type { NextFunction, Request, RequestHandler, Response } from "express";
import { HttpError } from "./errors.js";
import { isTailnetIp, normalizeIp } from "./net.js";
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

export function normalizeLogin(login: string): string {
  return login.trim().toLowerCase();
}

export interface IdentityOptions {
  whois: WhoIs;
  /** 테스트용. 기본은 소켓의 상대 주소. */
  remoteAddressOf?: (req: Request) => string | undefined;
}

/**
 * 접속한 기기의 tailnet IP. 앱이 메인 PC의 tailnet 주소에서 직접 들으므로 소켓 상대 주소가 곧 기기 주소다.
 * 신원 헤더는 보지 않는다(메인 PC에서 도는 다른 프로그램이 흉내 낼 수 있어서).
 */
export function clientTailnetIp(remote: string | undefined): string {
  const peer = normalizeIp(remote);
  if (!isTailnetIp(peer)) throw new HttpError(403, "NOT_TAILNET", "Tailscale로 접속한 기기만 쓸 수 있어요.");
  return peer;
}

export function identityMiddleware(opts: IdentityOptions): RequestHandler {
  const remoteOf = opts.remoteAddressOf ?? ((req: Request) => req.socket.remoteAddress);
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const ip = clientTailnetIp(remoteOf(req));
      const who = await opts.whois.lookup(ip);
      if (!who) throw new HttpError(403, "UNKNOWN_DEVICE", "tailnet에서 이 기기를 찾지 못했어요.");
      if (who.tags.length > 0) {
        throw new HttpError(403, "TAGGED_DEVICE", "태그가 붙은 기기에서는 쓸 수 없어요. 개인 계정으로 로그인한 기기에서 접속하세요.");
      }
      if (who.login.includes(":")) {
        // 사무실 PC 전용 직원의 계정 이름('main-pc:<id>')과 겹치지 않게 한다. 실제 Tailscale 로그인에는 ':'가 없다.
        throw new HttpError(403, "BAD_LOGIN", "이 Tailscale 계정 이름으로는 쓸 수 없어요.");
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
