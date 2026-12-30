import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import request from "supertest";
import { AccessHub } from "../src/access-hub.js";
import { createApp } from "../src/app.js";
import type { Pool } from "../src/db.js";
import { manualDir } from "../src/version.js";
import { PUBLIC_ORIGIN } from "./helpers/browser.js";
import { createTestDb } from "./helpers/db.js";
import { signIn } from "./helpers/fake.js";

// 앱 안에서 받는 설명서(#100). 계정은 모두 가짜다.
let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: Pool;
let staff: string;
let manager: string;
const empty = fs.mkdtempSync(path.join(os.tmpdir(), "pos-manual-"));

before(async () => {
  db = await createTestDb();
  pool = db.pool;
  await pool.query(
    `INSERT INTO users(tailscale_login, display_name, role, status, approved_at)
     VALUES ('kim@example.com', '김담당', 'staff', 'active', now()), ('boss@example.com', '박책임', 'manager', 'active', now())`,
  );
  staff = await signIn(pool, "kim@example.com");
  manager = await signIn(pool, "boss@example.com");
});
after(async () => {
  fs.rmSync(empty, { recursive: true, force: true });
  await db.drop();
});

const app = (dir?: string) => createApp({ pool, origin: "local", changes: { current: "1.0.1", notes: [] }, ...(dir !== undefined && { manualDir: dir }) });
const get = (p: string, cookie?: string, dir?: string) => {
  const r = request(app(dir)).get(p);
  return cookie ? r.set("Cookie", cookie) : r;
};

describe("설명서 받기", () => {
  it("담당자는 담당자용을 PDF 그대로 받고, 파일 이름은 한글이다", async () => {
    const r = await get("/api/manuals/staff.pdf", staff);
    assert.equal(r.status, 200);
    assert.equal(r.headers["content-type"], "application/pdf");
    assert.deepEqual(r.body, fs.readFileSync(path.join(manualDir, "staff.pdf")));
    const name = r.headers["content-disposition"] ?? "";
    assert.match(name, /^inline; filename="foodbank-pos-manual-staff-1\.0\.1\.pdf"; filename\*=UTF-8''/);
    assert.equal(decodeURIComponent(name.split("UTF-8''")[1]!), "FoodBank POS 설명서 담당자용 1.0.1.pdf");
  });

  it("앞 버전의 것이 남지 않게 저장하지 않고, 나눠 주지 않고, 다른 화면에 끼우지 못한다", async () => {
    const r = await get("/api/manuals/staff.pdf", staff).set("Range", "bytes=0-9");
    assert.equal(r.status, 200);
    assert.equal(r.headers["cache-control"], "no-store");
    assert.equal(r.headers["accept-ranges"], undefined);
    assert.equal(r.headers["content-security-policy"], "frame-ancestors 'none'");
    assert.equal(r.headers["x-content-type-options"], "nosniff");
  });

  it("책임자용은 책임자만 받는다", async () => {
    for (const p of ["/api/manuals/manager", "/api/manuals/manager.pdf", "/api/manuals/MANAGER.PDF"]) {
      const r = await get(p, staff);
      assert.equal(r.status, 403, p);
      assert.equal(r.body.error, "MANAGER_ONLY");
      assert.equal((await get(p, manager)).status, 200);
    }
    assert.equal((await get("/api/manuals/staff.pdf", manager)).status, 200);
  });

  it("PIN을 넣지 않았거나 등록하지 않은 PC에는 주지 않는다", async () => {
    assert.equal((await get("/api/manuals/staff.pdf")).body.error, "PIN_REQUIRED");
    const hub = new AccessHub(pool, { publicOrigin: PUBLIC_ORIGIN });
    const outside = createApp({ pool, hub, origin: "public" });
    const r = await request(outside).get("/api/manuals/staff.pdf").set("Host", new URL(PUBLIC_ORIGIN).host).set("Cookie", staff);
    assert.deepEqual([r.status, r.body.error], [401, "DEVICE_SESSION"]);
  });

  it("새 탭으로 열기 전에 물으면 주소를 준다", async () => {
    assert.deepEqual((await get("/api/manuals/staff", staff)).body, { url: "/api/manuals/staff.pdf" });
    assert.deepEqual((await get("/api/manuals/manager", manager)).body, { url: "/api/manuals/manager.pdf" });
  });

  it("파일이 없으면 까닭을 말하고, 없는 이름은 없는 주소다", async () => {
    for (const p of ["/api/manuals/staff", "/api/manuals/staff.pdf"]) {
      const r = await get(p, staff, empty);
      assert.deepEqual([r.status, r.body.error], [404, "MANUAL_MISSING"], p);
      assert.match(r.headers["content-type"] ?? "", /json/);
      assert.equal(r.headers["content-disposition"], undefined);
      assert.match(r.body.message, /설명서 파일이 없어요/);
    }
    for (const p of ["/api/manuals/manual.json", "/api/manuals/..%2f..%2fpackage.json", "/api/manuals/other.pdf"]) assert.equal((await get(p, manager)).body.error, "NOT_FOUND", p);
  });
});
