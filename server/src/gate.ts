import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { AccessState, DeviceRow, UserRow } from "./access.js";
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
    access?: { user: UserRow; device: DeviceRow };
  }
}

const BLOCKED: Record<Exclude<AccessState["state"], "ok">, [number, string]> = {
  pending_user: [403, "관리직 승인을 기다리고 있어요."],
  disabled: [403, "사용이 중지된 계정이에요. 관리직에게 문의하세요."],
  device_limit: [403, "등록할 수 있는 기기 수를 넘었어요. 쓰지 않는 기기를 해제하거나 관리직에게 요청하세요."],
  device_conflict: [403, "이 기기는 다른 계정에 등록돼 있어요. 관리직에게 해제를 요청하세요."],
  device_blocked: [403, "관리직이 해제한 기기예요. 다시 쓰려면 관리직에게 허용을 요청하세요."],
};

/** 승인된 계정 + 등록된 기기만 통과. */
export function requireAccess(deps: AccessDeps): RequestHandler {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const a = await deps.resolve(req);
      if (a.state !== "ok") {
        const [status, msg] = BLOCKED[a.state];
        throw new HttpError(status, a.state.toUpperCase(), msg);
      }
      req.access = { user: a.user, device: a.device };
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireManager(): RequestHandler {
  return (req, _res, next) => {
    if (req.access?.user.role !== "manager") {
      next(new HttpError(403, "MANAGER_ONLY", "관리직만 할 수 있어요."));
      return;
    }
    next();
  };
}
