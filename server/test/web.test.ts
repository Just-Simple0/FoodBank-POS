import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import request from "supertest";
import { createApp } from "../src/app.js";
import type { Pool } from "../src/db.js";
import type { WhoIs } from "../src/tailscale/whois.js";

// 화면 파일 내보내기는 DB를 쓰지 않는다.
const noWhois: WhoIs = { lookup: async () => null };
let dir: string;
let app: ReturnType<typeof createApp>;

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "pos-web-"));
  fs.mkdirSync(path.join(dir, "assets"));
  fs.writeFileSync(path.join(dir, "index.html"), "<!doctype html><title>POS</title>");
  fs.writeFileSync(path.join(dir, "assets", "index-abc123.js"), "console.log(1)");
  fs.writeFileSync(path.join(dir, "favicon.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
  app = createApp({ pool: {} as Pool, whois: noWhois, maxDevicesPerUser: 3, webDir: dir, logError: () => undefined });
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

  it("빌드 파일은 오래 캐시하고, 없는 파일은 404", async () => {
    const r = await request(app).get("/assets/index-abc123.js");
    assert.equal(r.status, 200);
    assert.match(r.headers["cache-control"] ?? "", /immutable/);
    const missing = await request(app).get("/assets/nope.js").set("Accept", "text/html");
    assert.equal(missing.status, 404);
    assert.doesNotMatch(missing.text, /<title>POS/);
  });

  it("public 파일도 내보낸다", async () => {
    const r = await request(app).get("/favicon.svg");
    assert.equal(r.status, 200);
  });

  it("앱 아이콘과 manifest는 누가 보냈는지 확인하지 않고 내준다", async () => {
    const pub = path.resolve(import.meta.dirname, "..", "..", "web", "public");
    const web = fs.mkdtempSync(path.join(os.tmpdir(), "pos-web-"));
    fs.cpSync(pub, web, { recursive: true });
    fs.writeFileSync(path.join(web, "index.html"), "<!doctype html><title>POS</title>");
    // DB를 건드리면 바로 드러나게 빈 것을 준다(누가 보냈는지 모르는 요청이다).
    const a = createApp({ pool: {} as Pool, whois: noWhois, maxDevicesPerUser: 3, webDir: web });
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
      for (const [file, type] of Object.entries(files)) {
        const r = await request(a).get(file);
        assert.equal(r.status, 200, file);
        assert.match(r.headers["content-type"] ?? "", type, file);
        // 업데이트로 아이콘이 바뀌면 바로 새것을 받고, 그대로면 다시 받지 않는다.
        assert.equal(r.headers["cache-control"], "no-cache", file);
        const again = await request(a).get(file).set("If-None-Match", r.headers["etag"]!);
        assert.equal(again.status, 304, file);
        // CSP에 manifest-src가 따로 없으니 default-src 'self'를 따른다.
        assert.match(r.headers["content-security-policy"] ?? "", /default-src 'self'/);
        assert.doesNotMatch(r.headers["content-security-policy"] ?? "", /manifest-src/);
      }
      const html = await request(a).get("/index.html");
      assert.equal(html.headers["cache-control"], "no-store");
    } finally {
      fs.rmSync(web, { recursive: true, force: true });
    }
  });

  it("/api 아래는 화면 대신 JSON 오류(신원 확인이 먼저)", async () => {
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
    const a = createApp({ pool: {} as Pool, whois: noWhois, maxDevicesPerUser: 3, webDir: dotted });
    const r = await request(a).get("/me").set("Accept", "text/html");
    assert.equal(r.status, 200);
    assert.match(r.text, /<title>POS/);

    const rel = createApp({ pool: {} as Pool, whois: noWhois, maxDevicesPerUser: 3, webDir: path.relative(process.cwd(), dir) });
    const r2 = await request(rel).get("/me").set("Accept", "text/html");
    assert.equal(r2.status, 200);
  });

  it("업데이트 중 index.html이 잠깐 없으면 503", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-web-"));
    fs.writeFileSync(path.join(tmp, "index.html"), "x");
    const a = createApp({ pool: {} as Pool, whois: noWhois, maxDevicesPerUser: 3, webDir: tmp });
    fs.rmSync(path.join(tmp, "index.html"));
    const r = await request(a).get("/me").set("Accept", "text/html");
    assert.equal(r.status, 503);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("web 폴더가 없으면 화면 없이 API만", async () => {
    const bare = createApp({ pool: {} as Pool, whois: noWhois, maxDevicesPerUser: 3, webDir: path.join(dir, "none") });
    const r = await request(bare).get("/").set("Accept", "text/html");
    assert.equal(r.status, 404);
  });
});
