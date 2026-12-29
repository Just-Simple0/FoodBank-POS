import fs from "node:fs";
import path from "node:path";
import express, { type ErrorRequestHandler, type Request } from "express";
import { ZodError } from "zod";
import { resolveAccess, type AccessState } from "./access.js";
import { safeError, type Pool } from "./db.js";
import { HttpError } from "./errors.js";
import { identityMiddleware } from "./identity.js";
import { isAllowedHost } from "./net.js";
import type { AccessDeps } from "./gate.js";
import type { DumpSource } from "./backup.js";
import { adminRouter } from "./routes/admin.js";
import { adminDataRouter } from "./routes/admin-data.js";
import { adminUpdateRouter } from "./routes/admin-update.js";
import type { UpdateChecker } from "./update-check.js";
import { adminApprovalsRouter, myApprovalsRouter } from "./routes/approvals.js";
import { customersRouter } from "./routes/customers.js";
import { meRouter } from "./routes/me.js";
import { pinRouter } from "./routes/pin.js";
import { resolvePinSession } from "./pin-session.js";
import { categoryPoliciesRouter, productsRouter } from "./routes/products.js";
import { provisionsRouter } from "./routes/provisions.js";
import { dashboardRouter } from "./routes/dashboard.js";
import { myTodayRouter } from "./routes/today.js";
import { statsRouter } from "./routes/stats.js";
import { HolidayCalendar, nagerHolidays, type HolidaySource } from "./holidays.js";
import { WhoIsUnavailableError, type WhoIs } from "./tailscale/whois.js";

interface AppOptions {
  pool: Pool;
  whois: WhoIs;
  maxDevicesPerUser: number;
  /** 화면 빌드 결과(web/dist) 폴더. 있으면 같은 주소에서 화면을 내보낸다. */
  webDir?: string;
  /** Host 검사에서 추가로 허용할 이름(PUBLIC_HOST). */
  publicHosts?: readonly string[];
  /** 테스트용. 기본은 소켓의 상대 주소. */
  remoteAddressOf?: (req: Request) => string | undefined;
  /** 서버 오류를 남길 곳. 개인정보가 담길 수 있는 요청 본문은 남기지 않는다. */
  logError?: (err: unknown) => void;
  /** 테스트용 현재 시각. 기본은 실제 시각. */
  now?: () => Date;
  /** 공휴일을 얻는 곳(통계 기준일). 기본은 공개 API(date.nager.at). 테스트에서는 가짜를 넣는다. */
  holidays?: HolidaySource;
  /** 테스트용 엑셀 내려받기 최대 줄 수. 기본은 50,000. */
  exportMax?: number;
  /** 백업 내보내기에 쓸 pg_dump(pos start가 넣는다). 없으면 백업 내보내기는 503. */
  dump?: DumpSource;
  /** 백업 내려받기가 이만큼 멈추면 끊는다(시험용). */
  backupStallMs?: number;
  /** 책임자 화면 업데이트 안내(pos start가 넣는다). 없으면 /api/admin/update는 없음(404). */
  updates?: UpdateChecker;
}

/** 값이 틀린 칸을 이만큼까지만 알려 준다. */
const ISSUES_SHOWN = 20;

export function createApp(opts: AppOptions) {
  const logError = (err: unknown) => (opts.logError ?? ((e) => console.error(e)))(safeError(err));
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", false);
  app.use((_req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      "Cache-Control": "no-store",
      // 화면은 이 서버의 파일만 쓴다(외부 CDN·인라인 스크립트 없음). 인라인 style은 UI 라이브러리가 위치 계산에 쓴다.
      "Content-Security-Policy":
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    });
    next();
  });

  // DNS 리바인딩 막기: 남의 도메인 이름으로 들어온 요청은 받지 않는다.
  app.use((req, _res, next) => {
    if (!isAllowedHost(req.headers.host, opts.publicHosts)) {
      next(new HttpError(421, "BAD_HOST", "이 주소로는 접속할 수 없어요."));
      return;
    }
    next();
  });

  // 다른 사이트가 브라우저를 시켜 보내는 요청(CSRF) 막기. 신원이 쿠키가 아니라 기기에서 오므로 SameSite가 통하지 않는다.
  // - 읽기 외의 요청은 JSON 본문만 받는다(폼 전송은 JSON을 보낼 수 없고, JSON fetch는 CORS 사전 요청에서 막힌다).
  // - 브라우저가 출처를 알려 주면 같은 출처만 받는다.
  // 화면 파일(GET)은 다른 사이트의 링크로 열어도 되므로 API에만 건다.
  app.use("/api", (req, _res, next) => {
    const site = req.get("sec-fetch-site");
    if (site && site !== "same-origin" && site !== "none") {
      next(new HttpError(403, "CROSS_SITE", "다른 사이트에서 보낸 요청은 받지 않아요."));
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD" && !req.is("application/json")) {
      next(new HttpError(415, "JSON_ONLY", "요청 본문은 JSON(application/json)이어야 해요."));
      return;
    }
    next();
  });

  // 엑셀 올리기는 본문이 커서 신원·권한을 확인한 뒤에 따로 읽는다(routes/customers.ts, routes/products.ts).
  const json = express.json({ limit: "1mb" });
  const bigBody = (path: string) => path.startsWith("/api/customers/import") || path.startsWith("/api/products/import");
  app.use((req, res, next) => (bigBody(req.path) ? next() : json(req, res, next)));

  // 메인 PC에서 상태 확인용. 신원 확인 없이 열리지만 아무 정보도 돌려주지 않는다.
  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.use("/api", identityMiddleware({ whois: opts.whois, remoteAddressOf: opts.remoteAddressOf }));

  const now = opts.now ?? (() => new Date());
  const deps: AccessDeps = {
    maxDevices: opts.maxDevicesPerUser,
    async resolve(req): Promise<AccessState> {
      if (!req.accessState) {
        const base = await resolveAccess(opts.pool, req.identity!, opts.maxDevicesPerUser);
        // 공용 계정의 기기(메인 PC)는 공용 계정 자신이 아니라 고른 직원으로 쓴다. 그 계정의 어느 기기든 마찬가지.
        req.accessState = base.state === "ok" && base.user.shared_account ? await resolvePinSession(opts.pool, req, base, now()) : base;
      }
      return req.accessState;
    },
  };

  app.use("/api/pin", pinRouter(opts.pool, deps, now));
  app.use("/api/me/approvals", myApprovalsRouter(opts.pool, deps));
  app.use("/api/me", myTodayRouter(opts.pool, deps));
  app.use("/api/me", meRouter(opts.pool, deps, now));
  app.use("/api/admin/approvals", adminApprovalsRouter(opts.pool, deps, now));
  if (opts.updates) app.use("/api/admin", adminUpdateRouter(opts.pool, deps, opts.updates, now));
  app.use("/api/admin", adminRouter(opts.pool, deps, now));
  app.use("/api/admin", adminDataRouter(opts.pool, deps, now, { dump: opts.dump, exportMax: opts.exportMax, backupStallMs: opts.backupStallMs, logError }));
  app.use("/api/customers", customersRouter(opts.pool, deps, now));
  app.use("/api/products", productsRouter(opts.pool, deps));
  app.use("/api/category-policies", categoryPoliciesRouter(opts.pool, deps));
  app.use("/api/provisions", provisionsRouter(opts.pool, deps, now));
  // 통계와 대시보드가 같은 공휴일 목록을 함께 기억한다.
  const holidays = new HolidayCalendar(opts.holidays ?? nagerHolidays(), now);
  app.use("/api/stats", statsRouter(opts.pool, deps, now, holidays, opts.exportMax));
  app.use("/api/dashboard", dashboardRouter(opts.pool, deps, now, holidays));

  app.use("/api", (_req, _res, next) => next(new HttpError(404, "NOT_FOUND", "없는 주소예요.")));

  // 화면. 신원 확인은 화면이 부르는 /api에서 하므로 파일 자체는 그대로 내보낸다(고객 정보가 들어 있지 않음).
  const webDir = opts.webDir ? path.resolve(opts.webDir) : undefined;
  if (webDir && fs.existsSync(path.join(webDir, "index.html"))) {
    // 이름에 해시가 붙은 빌드 파일만 오래 캐시한다. index.html은 매번 새로 받아 새 버전이 바로 보이게.
    app.use(
      "/assets",
      express.static(path.join(webDir, "assets"), {
        index: false,
        setHeaders: (res) => res.set("Cache-Control", "public, max-age=31536000, immutable"),
      }),
      (_req, res) => {
        res.status(404).type("text/plain").send("Not found");
      },
    );
    // 이름이 늘 같은 파일(아이콘, manifest 등)은 받아 두고 쓰되, 쓸 때마다 바뀌었는지 묻게 한다(그대로면 304).
    app.use(
      express.static(webDir, {
        index: false,
        setHeaders: (res, file) => {
          if (!file.endsWith(".html")) res.set("Cache-Control", "no-cache");
        },
      }),
    );
    // 주소창에 화면 경로를 직접 넣어도 앱이 열리게(React Router가 경로를 처리).
    app.get(/^\/(?!api(?:\/|$)).*/, (req, res, next) => {
      if (!req.accepts("html")) {
        next();
        return;
      }
      // root를 주어야 설치 경로에 점으로 시작하는 폴더가 있어도 막히지 않는다.
      res.sendFile("index.html", { root: webDir }, (err) => {
        if (err && !res.headersSent) {
          // 업데이트 중 파일이 잠깐 없을 때 등.
          res.status(503).type("text/plain").send("화면 파일을 찾지 못했어요. 잠시 뒤 새로 고치세요.");
        }
      });
    });
  }

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) });
      return;
    }
    if (err instanceof ZodError) {
      res.status(400).json({ error: "BAD_REQUEST", message: "요청 값이 올바르지 않아요.", issues: err.issues.slice(0, ISSUES_SHOWN).map((i) => i.path.join(".")) });
      return;
    }
    if (err instanceof WhoIsUnavailableError) {
      logError(err);
      res.status(503).json({ error: "TAILSCALE_UNAVAILABLE", message: "메인 PC의 Tailscale에 연결하지 못했어요." });
      return;
    }
    // 주소의 %XX가 글자로 풀리지 않음.
    if (err instanceof URIError) {
      res.status(400).json({ error: "BAD_REQUEST", message: "주소가 올바르지 않아요." });
      return;
    }
    if (err?.type === "entity.parse.failed") {
      res.status(400).json({ error: "BAD_JSON", message: "요청 본문을 읽지 못했어요." });
      return;
    }
    if (err?.type === "entity.too.large") {
      res.status(413).json({ error: "BODY_TOO_LARGE", message: "요청 본문이 너무 커요." });
      return;
    }
    // 그 밖의 본문 읽기 오류(인코딩 등)는 요청 쪽 문제다.
    if (err?.expose === true && typeof err.status === "number" && err.status >= 400 && err.status < 500) {
      res.status(err.status).json({ error: "BAD_REQUEST", message: "요청을 읽지 못했어요." });
      return;
    }
    logError(err);
    res.status(500).json({ error: "SERVER_ERROR", message: "서버 오류가 났어요." });
  };
  app.use(onError);

  return app;
}
