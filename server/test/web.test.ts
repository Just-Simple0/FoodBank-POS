import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import request from "supertest";
import zlib from "node:zlib";
import { AccessHub } from "../src/access-hub.js";
import { createApp } from "../src/app.js";
import type { Pool } from "../src/db.js";

// 화면 파일 내보내기는 DB를 쓰지 않는다.
let dir: string;
let app: ReturnType<typeof createApp>;
const BIG = "console.log('가짜 화면');\n".repeat(200);

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "pos-web-"));
  fs.mkdirSync(path.join(dir, "assets"));
  fs.writeFileSync(path.join(dir, "index.html"), "<!doctype html><title>POS</title>");
  fs.writeFileSync(path.join(dir, "assets", "index-abc123.js"), "console.log(1)");
  fs.writeFileSync(path.join(dir, "assets", "big-abc123.js"), BIG);
  fs.writeFileSync(path.join(dir, "assets", "big-abc123.js.br"), zlib.brotliCompressSync(BIG));
  fs.writeFileSync(path.join(dir, "favicon.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
  app = createApp({ pool: {} as Pool, origin: "local", webDir: dir, logError: () => undefined });
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("화면 파일", () => {
  it("첫 화면은 index.html, 캐시하지 않는다", async () => {
    const r = await request(app).get("/").set("Accept", "text/html");
    assert.equal(r.status, 200);
    assert.match(r.text, /<title>POS<\/title>/);
    assert.equal(r.headers["cache-control"], "no-store");
  });

  it("화면 경로를 주소창에 직접 넣어도 index.html", async () => {
    for (const p of ["/me", "/admin", "/customers/123"]) {
      const r = await request(app).get(p).set("Accept", "text/html");
      assert.equal(r.status, 200, p);
      assert.match(r.text, /<title>POS/);
    }
  });

  it("메인 PC의 화면을 localhost로 열면 127.0.0.1로 넘긴다. 파일과 /api는 그대로 준다", async () => {
    const get = (p: string, host: string) => request(app).get(p).set("Accept", "text/html").set("Host", host);
    for (const [host, to] of [["localhost:3000", "http://127.0.0.1:3000"], ["[::1]:3000", "http://127.0.0.1:3000"], ["LOCALHOST", "http://127.0.0.1"], ["[::1]", "http://127.0.0.1"]]) {
      const r = await get("/customers/3?q=%EA%B9%80", host!);
      assert.deepEqual([r.status, r.headers.location], [302, `${to}/customers/3?q=%EA%B9%80`], host);
      assert.equal(r.headers["cache-control"], "no-store");
    }
    // 주소 모양을 바꿔도 이 PC 밖으로는 넘기지 않는다.
    assert.match((await get("//example.com/x", "localhost:3000")).headers.location ?? "", /^http:\/\/127\.0\.0\.1:3000\/\//);
    assert.equal((await get("/customers/3", "127.0.0.1:3000")).status, 200);
    assert.equal((await get("/assets/index-abc123.js", "localhost:3000")).status, 200);
    assert.notEqual((await get("/api/nope", "localhost:3000")).status, 302);
    // 바깥 포트는 상관없다(개발용 데모가 localhost를 앱 주소로 쓴다).
    const hub = new AccessHub({} as Pool, { publicOrigin: "http://localhost:3101" });
    const pub = createApp({ pool: {} as Pool, hub, origin: "public", webDir: dir });
    assert.equal((await request(pub).get("/").set("Host", "localhost:3101").set("Accept", "text/html")).status, 200);
  });

  it("빌드 파일은 오래 캐시하고, 없는 파일은 404", async () => {
    const r = await request(app).get("/assets/index-abc123.js");
    assert.equal(r.status, 200);
    assert.match(r.headers["cache-control"] ?? "", /immutable/);
    const missing = await request(app).get("/assets/nope.js").set("Accept", "text/html");
    assert.equal(missing.status, 404);
    assert.doesNotMatch(missing.text, /<title>POS/);
  });

  it("빌드할 때 줄여 둔 것이 있으면 그것을 보내고, 브라우저가 못 풀면 그대로 보낸다", async () => {
    const get = (how: string) => request(app).get("/assets/big-abc123.js").set("Accept-Encoding", how);
    const small = await get("gzip, deflate, br");
    assert.equal(small.status, 200);
    assert.equal(small.headers["content-encoding"], "br");
    assert.match(small.headers["content-type"] ?? "", /javascript/);
    assert.match(small.headers["cache-control"] ?? "", /immutable/);
    assert.match(small.headers.vary ?? "", /Accept-Encoding/i);
    assert.ok(Number(small.headers["content-length"]) < 200);
    const plain = await get("identity");
    assert.equal(plain.headers["content-encoding"], undefined);
    assert.match(plain.headers.vary ?? "", /Accept-Encoding/i);
    assert.equal(Number(plain.headers["content-length"]), Buffer.byteLength(BIG));
    // 줄여 둔 것이 없는 파일은 전처럼. 이름으로 폴더 밖을 볼 수 없다.
    assert.equal((await request(app).get("/assets/index-abc123.js").set("Accept-Encoding", "br")).headers["content-encoding"], undefined);
    assert.notEqual((await request(app).get("/assets/..%2findex.html").set("Accept-Encoding", "br")).status, 200);
  });

  it("public 파일도 내보낸다", async () => {
    const r = await request(app).get("/favicon.svg");
    assert.equal(r.status, 200);
  });

  it("앱 아이콘과 manifest는 등록 안 된 PC에서도 두 포트 모두 열린다", async () => {
    const pub = path.resolve(import.meta.dirname, "..", "..", "web", "public");
    const web = fs.mkdtempSync(path.join(os.tmpdir(), "pos-web-"));
    fs.cpSync(pub, web, { recursive: true });
    fs.writeFileSync(path.join(web, "index.html"), "<!doctype html><title>POS</title>");
    // DB를 건드리면 바로 드러나게 빈 것을 준다(쿠키도 등록도 없는 요청이다).
    const pool = {} as Pool;
    const hub = new AccessHub(pool, { publicOrigin: "https://pos.example.com" });
    const ports = [
      ["localhost", createApp({ pool, origin: "local", webDir: web })],
      ["pos.example.com", createApp({ pool, hub, origin: "public", webDir: web })],
    ] as const;
    const files = {
      "/manifest.webmanifest": /^application\/manifest\+json/,
      "/favicon.svg": /^image\/svg\+xml/,
      "/favicon.ico": /^image\/(x-icon|vnd\.microsoft\.icon)/,
      "/apple-touch-icon.png": /^image\/png/,
      "/icons/icon-192.png": /^image\/png/,
      "/icons/icon-512.png": /^image\/png/,
      "/icons/maskable-192.png": /^image\/png/,
      "/icons/maskable-512.png": /^image\/png/,
    };
    try {
      for (const [host, a] of ports) {
        for (const [file, type] of Object.entries(files)) {
          const r = await request(a).get(file).set("Host", host);
          assert.equal(r.status, 200, `${host}${file}`);
          assert.match(r.headers["content-type"] ?? "", type, file);
          // 업데이트로 아이콘이 바뀌면 바로 새것을 받고, 그대로면 다시 받지 않는다.
          assert.equal(r.headers["cache-control"], "no-cache", file);
          const again = await request(a).get(file).set("Host", host).set("If-None-Match", r.headers["etag"]!);
          assert.equal(again.status, 304, file);
          // CSP에 manifest-src가 따로 없으니 default-src 'self'를 따른다.
          assert.match(r.headers["content-security-policy"] ?? "", /default-src 'self'/);
          assert.doesNotMatch(r.headers["content-security-policy"] ?? "", /manifest-src/);
        }
        const html = await request(a).get("/index.html").set("Host", host);
        assert.equal(html.headers["cache-control"], "no-store");
      }
    } finally {
      fs.rmSync(web, { recursive: true, force: true });
    }
  });

  it("/api 아래는 화면 대신 JSON 오류", async () => {
    for (const p of ["/api/nope", "/api"]) {
      const r = await request(app).get(p).set("Accept", "text/html");
      assert.ok(r.status >= 400, p);
      assert.match(r.headers["content-type"] ?? "", /json/, p);
      assert.doesNotMatch(r.text, /<title>POS/, p);
    }
  });

  it("모든 응답에 CSP와 보안 헤더", async () => {
    const r = await request(app).get("/").set("Accept", "text/html");
    const csp = r.headers["content-security-policy"] ?? "";
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /script-src 'self'(;|$)/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.equal(r.headers["x-frame-options"], "DENY");
    assert.equal(r.headers["x-content-type-options"], "nosniff");
  });

  it("화면 파일도 Host 검사를 거친다", async () => {
    const r = await request(app).get("/").set("Host", "evil.example.com").set("Accept", "text/html");
    assert.equal(r.status, 421);
  });

  it("다른 사이트에서 연 링크로도 화면은 열린다(API만 막음)", async () => {
    const r = await request(app).get("/me").set("Sec-Fetch-Site", "cross-site").set("Accept", "text/html");
    assert.equal(r.status, 200);
  });

  it("설치 경로에 점으로 시작하는 폴더가 있거나 상대 경로여도 열린다", async () => {
    const dotted = path.join(dir, ".hidden", "dist");
    fs.mkdirSync(dotted, { recursive: true });
    fs.copyFileSync(path.join(dir, "index.html"), path.join(dotted, "index.html"));
    const a = createApp({ pool: {} as Pool, origin: "local", webDir: dotted });
    const r = await request(a).get("/me").set("Accept", "text/html");
    assert.equal(r.status, 200);
    assert.match(r.text, /<title>POS/);

    const rel = createApp({ pool: {} as Pool, origin: "local", webDir: path.relative(process.cwd(), dir) });
    const r2 = await request(rel).get("/me").set("Accept", "text/html");
    assert.equal(r2.status, 200);
  });

  it("업데이트 중 index.html이 잠깐 없으면 503", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-web-"));
    fs.writeFileSync(path.join(tmp, "index.html"), "x");
    const a = createApp({ pool: {} as Pool, origin: "local", webDir: tmp });
    fs.rmSync(path.join(tmp, "index.html"));
    const r = await request(a).get("/me").set("Accept", "text/html");
    assert.equal(r.status, 503);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("web 폴더가 없으면 화면 없이 API만", async () => {
    const bare = createApp({ pool: {} as Pool, origin: "local", webDir: path.join(dir, "none") });
    const r = await request(bare).get("/").set("Accept", "text/html");
    assert.equal(r.status, 404);
  });
});
