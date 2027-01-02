import fs from "node:fs";
import path from "node:path";
import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import { ZodError } from "zod";
import { AccessHub } from "./access-hub.js";
import { compressJson, precompressed } from "./compress.js";
import { safeError, type Pool } from "./db.js";
import { HttpError } from "./errors.js";
import { accessDeps, mainPcGate, refuseRelayed, registeredGate, type Origin } from "./gate.js";
import { elsewhereOnThisPc, isLocalHost, isPublicHost } from "./net.js";
import type { DumpSource } from "./backup.js";
import { adminRouter } from "./routes/admin.js";
import { adminDataRouter } from "./routes/admin-data.js";
import type { PublicAddress } from "./public-access.js";
import { adminDevicesRouter } from "./routes/admin-devices.js";
import { adminUpdateRouter } from "./routes/admin-update.js";
import type { UpdateChecker } from "./update-check.js";
import { adminApprovalsRouter, myApprovalsRouter } from "./routes/approvals.js";
import { changesRouter, type AppChanges } from "./routes/changes.js";
import { counterRouter } from "./routes/counter.js";
import { customersRouter } from "./routes/customers.js";
import { manualsRouter } from "./routes/manuals.js";
import { meRouter } from "./routes/me.js";
import { pinRouter } from "./routes/pin.js";
import { registerRouter } from "./routes/register.js";
import { categoryPoliciesRouter, productsRouter } from "./routes/products.js";
import { provisionsRouter } from "./routes/provisions.js";
import { dashboardRouter } from "./routes/dashboard.js";
import { myTodayRouter } from "./routes/today.js";
import { statsRouter } from "./routes/stats.js";
import { appNotes, appVersion, manualDir } from "./version.js";
import { HolidayCalendar, nagerHolidays, type HolidaySource } from "./holidays.js";

interface AppOptions {
  pool: Pool;
  /**
   * 어느 포트에서 쓸 앱인지. local은 요청을 모두 메인 PC로 보므로 127.0.0.1에만 열고 절대 밖으로 잇지 않는다.
   * public은 등록된 PC만 쓴다.
   */
  origin: Origin;
  /** 두 포트의 앱이 함께 쓰는 접속 상태. public에는 꼭 준다. local만 쓸 때는 빼도 된다. */
  hub?: AccessHub;
  /** 화면 빌드 결과(web/dist) 폴더. 있으면 같은 주소에서 화면을 내보낸다. */
  webDir?: string;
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
  /** pos.env에 적힌 자동 백업 시각(한국 시간 하루 중 분, pos start가 넣는다). 자동 백업을 설정하지 않았으면 없다. */
  autoBackupAt?: number | undefined;
  /** 백업 내려받기가 이만큼 멈추면 끊는다(시험용). */
  backupStallMs?: number;
  /** 등록에 쓰는 세 주소가 본문을 기다리는 시간(시험용). 기본은 10초. */
  registerBodyMs?: number;
  /** 책임자 화면 업데이트 안내(pos start가 넣는다). 없으면 /api/admin/update는 없음(404). */
  updates?: UpdateChecker;
  /** 지금 버전과 바뀐 점(시험용). 기본은 이 앱의 것(CHANGELOG.md). */
  changes?: AppChanges;
  /** 설명서 PDF가 있는 폴더(시험용). 기본은 앱에 함께 넣은 것. */
  manualDir?: string;
  /** 다른 PC가 여는 주소의 상태(pos start가 넣는다). 없으면 hub에 정해 둔 주소로 답한다. */
  publicAddress?: () => PublicAddress;
}

/** 값이 틀린 칸을 이만큼까지만 알려 준다. */
const ISSUES_SHOWN = 20;

/** 읽기 외의 요청은 JSON 본문만 받는다(폼 전송은 JSON을 보낼 수 없고, JSON fetch는 CORS 사전 요청에서 막힌다). */
const jsonOnly: RequestHandler = (req, _res, next) => {
  const ok = req.method === "GET" || req.method === "HEAD" || req.is("application/json");
  next(ok ? undefined : new HttpError(415, "JSON_ONLY", "요청 본문은 JSON(application/json)이어야 해요."));
};

/** 등록에 쓰는 요청은 4KB까지라 금방 온다. */
const REGISTER_BODY_MS = 10_000;

/** 본문이 ms 안에 다 오지 않으면 연결을 끊는다. */
const bodyWithin = (ms: number): RequestHandler => (req, _res, next) => {
  const timer = setTimeout(() => req.socket.destroy(), ms);
  const off = () => clearTimeout(timer);
  req.once("end", off).once("close", off);
  next();
};

/** 지금 내보내는 화면이 쓰는 빌드 파일들. 이름에 내용의 해시가 붙어 있어, 화면은 자기가 연 것과 견줘 옛 화면인지 안다. */
function webAssets(webDir: string | undefined): string[] {
  if (!webDir) return [];
  try {
    const html = fs.readFileSync(path.join(webDir, "index.html"), "utf8");
    return [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]!);
  } catch {
    return [];
  }
}

export function createApp(opts: AppOptions) {
  const now = opts.now ?? (() => new Date());
  const hub = opts.hub ?? new AccessHub(opts.pool, { now });
  const local = opts.origin === "local";
  const logError = (err: unknown) => (opts.logError ?? ((e) => console.error(e)))(safeError(err));
  if (!local && !opts.hub) throw new Error("바깥 포트의 앱에는 로컬 포트의 앱과 함께 쓰는 hub를 주세요.");
  const web = webAssets(opts.webDir);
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
      ...(!local && hub.publicOrigin?.startsWith("https:") ? { "Strict-Transport-Security": "max-age=31536000" } : {}),
    });
    next();
  });

  // DNS 리바인딩 막기: 남의 도메인 이름으로 들어온 요청은 받지 않는다. 로컬은 이 PC 안의 이름만, 바깥은 지금 앱 주소만(주소가 없으면 모두 거절).
  // 두 포트가 서로의 이름을 받지 않으므로, 한쪽으로 갈 요청이 다른 쪽에서 통하지도 않는다.
  app.use((req, _res, next) => {
    const host = req.headers.host;
    const ok = local ? isLocalHost(host) : hub.publicOrigin !== null && isPublicHost(host, hub.publicOrigin);
    next(ok ? undefined : new HttpError(421, "BAD_HOST", "이 주소로는 접속할 수 없어요."));
  });
  if (local) app.use(refuseRelayed());

  // 다른 사이트가 브라우저를 시켜 보내는 요청(CSRF) 막기. 브라우저가 출처를 알려 주면 같은 출처만 받는다.
  // 쿠키의 SameSite만으로는 모자라다: 메인 PC는 쿠키 없이도 직원 이름이 보이고, localhost의 다른 포트는 같은 사이트로 친다.
  // 화면 파일(GET)은 다른 사이트의 링크로 열어도 되므로 API에만 건다.
  app.use("/api", (req, _res, next) => {
    const site = req.get("sec-fetch-site");
    const from = req.get("origin");
    const same = (!site || site === "same-origin" || site === "none") && (!from || from === (local ? `http://${req.headers.host}` : hub.publicOrigin));
    next(same ? undefined : new HttpError(403, "CROSS_SITE", "다른 사이트에서 보낸 요청은 받지 않아요."));
  });

  // 이 PC에서 상태 확인용(pos service·update). 아무 정보도 돌려주지 않는다. 바깥 포트에는 없다.
  if (local) {
    app.get("/api/health", (_req, res) => {
      res.json({ ok: true });
    });
    app.use("/api", mainPcGate(opts.pool, hub));
  } else {
    // 등록 안 된 브라우저가 부를 수 있는 것은 등록에 필요한 세 곳뿐. 나머지는 본문을 읽기 전에 같은 답으로 돌려보낸다.
    app.post(["/api/device/challenge", "/api/device/session", "/api/register"], bodyWithin(opts.registerBodyMs ?? REGISTER_BODY_MS), jsonOnly);
    app.use("/api", registerRouter(opts.pool, hub, now, () => (opts.updates?.applied()?.reload ? web : undefined)));
    app.use("/api", registeredGate(opts.pool, hub));
  }

  app.use("/api", jsonOnly);
  // 엑셀 올리기는 본문이 커서 직원과 권한을 확인한 뒤에 따로 읽는다(routes/customers.ts, routes/products.ts).
  const json = express.json({ limit: "1mb" });
  const bigBody = (path: string) => path.startsWith("/customers/import") || path.startsWith("/products/import");
  app.use("/api", (req, res, next) => (bigBody(req.path) ? next() : json(req, res, next)));

  const deps = accessDeps(opts.pool, opts.origin, hub, now);

  // 목록을 주는 길만 줄여 보낸다. 등록 링크·번호와 PIN이 오가는 길(/api/admin, /api/pin, /api/me, 등록)은 넣지 않는다(compress.ts).
  app.use(["/api/counter", "/api/products", "/api/customers", "/api/provisions", "/api/stats", "/api/dashboard"], compressJson());

  app.use("/api/pin", pinRouter(opts.pool, deps, now));
  app.use("/api/me/approvals", myApprovalsRouter(opts.pool, deps));
  app.use("/api/me", myTodayRouter(opts.pool, deps));
  const changes = opts.changes ?? { current: appVersion(), notes: appNotes() };
  app.use("/api/me", changesRouter(opts.pool, deps, changes));
  app.use("/api/me", meRouter(opts.pool, deps, now, { web, changes, updates: opts.updates }));
  app.use("/api/manuals", manualsRouter(deps, opts.manualDir ?? manualDir, changes.current));
  app.use("/api/admin/approvals", adminApprovalsRouter(opts.pool, deps, now));
  if (opts.updates) app.use("/api/admin", adminUpdateRouter(opts.pool, deps, opts.updates, now));
  app.use("/api/admin", adminDevicesRouter(opts.pool, deps, now, opts.publicAddress));
  app.use("/api/admin", adminRouter(opts.pool, deps, now, changes.current));
  app.use("/api/admin", adminDataRouter(opts.pool, deps, now, { dump: opts.dump, autoBackupAt: opts.autoBackupAt, exportMax: opts.exportMax, backupStallMs: opts.backupStallMs, logError }));
  app.use("/api/customers", customersRouter(opts.pool, deps, now));
  app.use("/api/products", productsRouter(opts.pool, deps));
  app.use("/api/category-policies", categoryPoliciesRouter(opts.pool, deps, now));
  app.use("/api/provisions", provisionsRouter(opts.pool, deps, now));
  app.use("/api/counter", counterRouter(opts.pool, deps, now));
  // 통계와 대시보드가 같은 공휴일 목록을 함께 기억한다.
  const holidays = new HolidayCalendar(opts.holidays ?? nagerHolidays(), now);
  app.use("/api/stats", statsRouter(opts.pool, deps, now, holidays, opts.exportMax));
  app.use("/api/dashboard", dashboardRouter(opts.pool, deps, now, holidays, opts.autoBackupAt));

  app.use("/api", (_req, _res, next) => next(new HttpError(404, "NOT_FOUND", "없는 주소예요.")));

  // 화면. 누구인지는 화면이 부르는 /api에서 보므로 파일 자체는 그대로 내보낸다(고객 정보가 들어 있지 않음).
  const webDir = opts.webDir ? path.resolve(opts.webDir) : undefined;
  if (webDir && fs.existsSync(path.join(webDir, "index.html"))) {
    // 이름에 해시가 붙은 빌드 파일만 오래 캐시한다. index.html은 매번 새로 받아 새 버전이 바로 보이게.
    app.use(
      "/assets",
      precompressed(path.join(webDir, "assets")),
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
      // 메인 PC의 주소는 127.0.0.1 하나로 모은다. localhost로 연 화면(예전 바로가기, 즐겨찾기, 직접 친 주소)은 그리로 넘긴다.
      // 파일과 /api는 넘기지 않는다: 이미 열려 있던 화면이 다른 출처로 막히지 않게.
      const at = local ? elsewhereOnThisPc(req.headers.host) : null;
      if (at !== null) {
        res.redirect(302, `http://127.0.0.1${at}${req.originalUrl}`);
        return;
      }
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

  // 없는 주소. Express의 기본 답은 본문을 끝까지 받은 뒤에야 나가, 본문을 보내다 마는 연결이 오래 남는다.
  app.use((_req, res) => {
    res.status(404).set("Connection", "close").type("text/plain").send("Not found");
  });

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) });
      return;
    }
    if (err instanceof ZodError) {
      res.status(400).json({ error: "BAD_REQUEST", message: "요청 값이 올바르지 않아요.", issues: err.issues.slice(0, ISSUES_SHOWN).map((i) => i.path.join(".")) });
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
      // 남은 본문을 끝까지 받아 주지 않는다.
      res.set("Connection", "close");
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
