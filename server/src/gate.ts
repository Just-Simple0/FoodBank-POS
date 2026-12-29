import type { NextFunction, Request, RequestHandler, Response } from "express";
import { mainDevice, sharedDeviceContext, touchDevice, usableDevice, type AccessState, type DeviceRow, type PinSession, type UserRow } from "./access.js";
import type { AccessHub, LiveRequest } from "./access-hub.js";
import { cookieNames, readCookie } from "./cookies.js";
import type { Pool } from "./db.js";
import { HttpError } from "./errors.js";
import { isLoopback } from "./net.js";
import { resolvePinSession } from "./pin-session.js";

/**
 * 앱이 듣는 두 포트.
 * - local: 메인 PC 안의 주소(127.0.0.1). 메인 PC로 본다.
 * - public: 다른 PC가 들어오는 포트. 등록된 PC만 쓴다.
 * 어느 쪽인지는 createApp을 부를 때 정한다. 요청의 IP나 헤더로 가르지 않는다(바깥에서 온 요청도 127.0.0.1에서 넘어온다).
 */
export type Origin = "local" | "public";

export interface AccessDeps {
  origin: Origin;
  hub: AccessHub;
  /** 고른 직원까지 확인한 상태(요청마다 한 번만 계산). gate를 지난 요청에만 부른다. */
  resolve(req: Request): Promise<AccessState>;
}

declare module "express-serve-static-core" {
  interface Request {
    /** gate를 지난 요청의 기기. */
    device?: DeviceRow;
    /** 이 요청이 쓰는 연결. 직원의 세션을 끝낼 때 끊는다. */
    live?: LiveRequest;
    accessState?: AccessState;
    /** requireAccess를 지난 요청에만 있다. */
    access?: { user: UserRow; device: DeviceRow; pin: PinSession };
  }
}

export function accessDeps(pool: Pool, origin: Origin, hub: AccessHub, now: () => Date): AccessDeps {
  return {
    origin,
    hub,
    async resolve(req) {
      if (!req.accessState) {
        const at = now();
        let cuts: number;
        let a: AccessState;
        // 확인하는 사이에 누군가의 세션을 끝냈으면 다시 본다. 확인이 끝나면 바로 직원을 적어, 그 뒤에 끝내면 이 연결도 끊긴다.
        do {
          cuts = hub.userCuts;
          a = await resolvePinSession(pool, req, origin, req.device!, at);
        } while (cuts !== hub.userCuts);
        if (a.state === "ok") {
          if (req.live) req.live.userId = a.user.id;
          await touchDevice(pool, a.device.id, at);
        }
        req.accessState = a;
      }
      return req.accessState;
    },
  };
}

/** 중계(tailscale serve·funnel, 리버스 프록시)가 붙이는 헤더. 메인 PC의 브라우저가 직접 연 요청에는 없다. */
const RELAY_HEADERS = ["forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip", "tailscale-user-login", "tailscale-funnel-request"];

/**
 * 로컬 포트를 실수로 웹 중계(serve, Funnel, 리버스 프록시)로 이어도 등록 없이 메인 PC로 쓰이지 않게, 중계를 거친 요청은 받지 않는다.
 * 연결을 그대로 넘기는 방식(tailscale serve --tcp)은 헤더가 없어 여기서 알 수 없다. 그런 설정은 public-access.ts가 찾아 책임자 화면에 알린다.
 */
export function refuseRelayed(): RequestHandler {
  return (req, _res, next) => {
    const relayed = RELAY_HEADERS.some((h) => req.headers[h] !== undefined) || !isLoopback(req.socket.remoteAddress ?? "");
    next(relayed ? new HttpError(403, "NOT_LOCAL", "이 주소는 메인 PC에서만 열 수 있어요.") : undefined);
  };
}

/** 로컬 포트로 온 요청은 메인 PC다. */
export function mainPcGate(pool: Pool, hub: AccessHub): RequestHandler {
  return async (req, res, next) => {
    try {
      req.device = await mainDevice(pool);
      req.live = hub.track(req.device.id, req.socket, res);
    } catch (err) {
      next(err);
      return;
    }
    next();
  };
}

/** 등록 안 된 요청에 하는 단 하나의 답. 어느 주소가 있는지, 쿠키가 왜 안 통하는지 말하지 않는다. */
const notRegistered = () => new HttpError(401, "DEVICE_SESSION", "등록된 PC에서만 쓸 수 있어요.");

/**
 * 바깥 포트의 문. 기기 세션 쿠키가 있고 그 기기를 지금 쓸 수 있어야 지난다. 본문을 읽기 전에 건다.
 * 쿠키가 없거나 우리가 만든 것이 아니면 DB도 보지 않는다.
 */
export function registeredGate(pool: Pool, hub: AccessHub): RequestHandler {
  return async (req, res, next) => {
    try {
      const token = readCookie(req, cookieNames.device);
      const session = token ? hub.tokens.readDeviceCookie(token) : null;
      if (session) {
        // 확인하기 전에 먼저 적어 둔다. 확인하는 사이에 중지하면 이 연결도 끊긴다.
        req.live = hub.track(session.deviceId, req.socket, res);
        const device = await usableDevice(pool, session.deviceId, session.epoch);
        if (device) {
          req.device = device;
          next();
          return;
        }
      }
      // 답한 뒤에 남은 본문을 끝까지 받아 주지 않는다.
      if (req.headers["content-length"] !== undefined || req.headers["transfer-encoding"] !== undefined) res.set("Connection", "close");
      throw notRegistered();
    } catch (err) {
      next(err);
    }
  };
}

/** 직원을 고르고 PIN을 넣은 요청만 통과. 임시 PIN을 아직 바꾸지 않았으면 allowPinChange인 곳(PIN 바꾸기)만 연다. */
export function requireAccess(deps: AccessDeps, opts: { allowPinChange?: boolean } = {}): RequestHandler {
  return async (req: Request, _res: Response, next: NextFunction) => {
    let a: AccessState;
    try {
      a = await deps.resolve(req);
      if (a.state !== "ok") throw new HttpError(403, "PIN_REQUIRED", "직원을 고르고 PIN을 넣으세요.");
      if (a.pin.mustChange && !opts.allowPinChange) {
        throw new HttpError(403, "PIN_CHANGE_REQUIRED", "책임자가 준 임시 PIN이에요. 먼저 내 PIN으로 바꾸세요.");
      }
    } catch (err) {
      next(err);
      return;
    }
    req.access = { user: a.user, device: a.device, pin: a.pin };
    // 이 요청을 처리하는 동안 남기는 감사 기록에 어느 PC의 어느 세션인지 함께 남긴다.
    sharedDeviceContext.run({ deviceId: a.device.id, pinSessionId: a.pin.id }, next);
  };
}

export function requireManager(): RequestHandler {
  return (req, _res, next) => {
    if (req.access?.user.role !== "manager") {
      next(new HttpError(403, "MANAGER_ONLY", "책임자만 할 수 있어요."));
      return;
    }
    next();
  };
}
