import express, { type ErrorRequestHandler, type Request } from "express";
import { ZodError } from "zod";
import { resolveAccess, type AccessState } from "./access.js";
import type { IdentityMode } from "./config.js";
import type { Pool } from "./db.js";
import { HttpError } from "./errors.js";
import { identityMiddleware } from "./identity.js";
import type { AccessDeps } from "./gate.js";
import { adminRouter } from "./routes/admin.js";
import { meRouter } from "./routes/me.js";
import { WhoIsUnavailableError, type WhoIs } from "./tailscale/whois.js";

export interface AppOptions {
  pool: Pool;
  whois: WhoIs;
  identityMode: IdentityMode;
  maxDevicesPerUser: number;
  /** 테스트용. 기본은 소켓의 상대 주소. */
  remoteAddressOf?: (req: Request) => string | undefined;
  /** 서버 오류를 남길 곳. 개인정보가 담길 수 있는 요청 본문은 남기지 않는다. */
  logError?: (err: unknown) => void;
}

export function createApp(opts: AppOptions) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", false);
  app.use((_req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      "Cache-Control": "no-store",
    });
    next();
  });
  app.use(express.json({ limit: "1mb" }));

  // 서버 PC에서 상태 확인용. 신원 확인 없이 열리지만 아무 정보도 돌려주지 않는다.
  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.use("/api", identityMiddleware({ mode: opts.identityMode, whois: opts.whois, remoteAddressOf: opts.remoteAddressOf }));

  const deps: AccessDeps = {
    maxDevices: opts.maxDevicesPerUser,
    async resolve(req): Promise<AccessState> {
      if (!req.accessState) req.accessState = await resolveAccess(opts.pool, req.identity!, opts.maxDevicesPerUser);
      return req.accessState;
    },
  };

  app.use("/api/me", meRouter(opts.pool, deps));
  app.use("/api/admin", adminRouter(opts.pool, deps));

  app.use("/api", (_req, _res, next) => next(new HttpError(404, "NOT_FOUND", "없는 주소예요.")));

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.code, message: err.message });
      return;
    }
    if (err instanceof ZodError) {
      res.status(400).json({ error: "BAD_REQUEST", message: "요청 값이 올바르지 않아요.", issues: err.issues.map((i) => i.path.join(".")) });
      return;
    }
    if (err instanceof WhoIsUnavailableError) {
      (opts.logError ?? ((e) => console.error(e)))(err);
      res.status(503).json({ error: "TAILSCALE_UNAVAILABLE", message: "서버 PC의 Tailscale에 연결하지 못했어요." });
      return;
    }
    if (err?.type === "entity.parse.failed") {
      res.status(400).json({ error: "BAD_JSON", message: "요청 본문을 읽지 못했어요." });
      return;
    }
    (opts.logError ?? ((e) => console.error(e)))(err);
    res.status(500).json({ error: "SERVER_ERROR", message: "서버 오류가 났어요." });
  };
  app.use(onError);

  return app;
}
