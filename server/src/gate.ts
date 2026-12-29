import type { NextFunction, Request, RequestHandler, Response } from "express";
import { sharedDeviceContext, type AccessState, type DeviceRow, type PinSession, type UserRow } from "./access.js";
import { HttpError } from "./errors.js";

export interface AccessDeps {
  maxDevices: number;
  /** 요청의 신원으로 접근 상태를 구한다(요청마다 한 번만 계산). */
  resolve(req: Request): Promise<AccessState>;
}

declare module "express-serve-static-core" {
  interface Request {
    accessState?: AccessState;
    /** requireAccess를 지난 요청에만 있다. */
    access?: { user: UserRow; device: DeviceRow; pin?: PinSession };
  }
}

const BLOCKED: Record<Exclude<AccessState["state"], "ok">, [number, string]> = {
  pending_user: [403, "책임자 승인을 기다리고 있어요."],
  disabled: [403, "사용이 중지된 계정이에요. 책임자에게 문의하세요."],
  device_limit: [403, "등록할 수 있는 기기 수를 넘었어요. 쓰지 않는 기기를 해제하거나 책임자에게 요청하세요."],
  device_conflict: [403, "이 기기는 다른 계정에 등록돼 있어요. 책임자에게 해제를 요청하세요."],
  device_blocked: [403, "책임자가 해제한 기기예요. 다시 쓰려면 책임자에게 허용을 요청하세요."],
  pin_required: [403, "사무실 PC예요. 직원을 고르고 PIN을 넣으세요."],
};

/**
 * 승인된 계정 + 등록된 기기만 통과.
 * 공용 기기에서는 고른 직원으로 통과하고, 임시 PIN을 아직 바꾸지 않았으면 allowPinChange인 곳(PIN 바꾸기)만 연다.
 */
export function requireAccess(deps: AccessDeps, opts: { allowPinChange?: boolean } = {}): RequestHandler {
  return async (req: Request, _res: Response, next: NextFunction) => {
    let a: AccessState;
    try {
      a = await deps.resolve(req);
      if (a.state !== "ok") {
        const [status, msg] = BLOCKED[a.state];
        throw new HttpError(status, a.state.toUpperCase(), msg);
      }
      if (a.pin?.mustChange && !opts.allowPinChange) {
        throw new HttpError(403, "PIN_CHANGE_REQUIRED", "책임자가 준 임시 PIN이에요. 먼저 내 PIN으로 바꾸세요.");
      }
    } catch (err) {
      next(err);
      return;
    }
    req.access = { user: a.user, device: a.device, pin: a.pin };
    // 공용 기기에서 고른 직원의 요청이면 감사 기록에 기기와 세션을 함께 남긴다(이 요청을 처리하는 동안).
    if (a.pin) sharedDeviceContext.run({ deviceId: a.device.id, pinSessionId: a.pin.id }, next);
    else next();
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
