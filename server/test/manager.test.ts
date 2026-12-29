import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { createApp } from "../src/app.js";
import type { Pool } from "../src/db.js";
import { openAppDb } from "../src/ops/app-db.js";
import { createManager, listManagers, ManagerError, resetManagerPin } from "../src/manager.js";
import { verifyPin, weakPinReason } from "../src/pin.js";
import { Browser } from "./helpers/browser.js";
import { createTestDb } from "./helpers/db.js";

// 메인 PC의 관리자 명령(pos create-manager, pos reset-pin). 이름은 모두 가짜다.
let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: Pool;

before(async () => {
  db = await createTestDb();
  pool = db.pool;
});
after(async () => {
  await db.drop();
});
beforeEach(async () => {
  await pool.query("TRUNCATE notifications, audit_logs, pin_sessions, devices, users RESTART IDENTITY CASCADE");
});

const browser = () => new Browser(createApp({ pool, origin: "local", logError: () => undefined }));

describe("첫 책임자 만들기", () => {
  it("이름과 PIN으로 만들면 메인 PC에서 바로 들어간다(임시 PIN이 아니다)", async () => {
    const id = await createManager(pool, "  박  책임 ", "482913");
    const main = browser();
    assert.deepEqual((await main.get("/api/pin/staff")).body.staff, [{ id, name: "박 책임", role: "manager", locked: false }]);
    assert.equal((await main.post("/api/pin/login", { userId: id, pin: "482913" })).status, 200);
    assert.equal((await main.get("/api/admin/devices")).status, 200);
    const { rows } = await pool.query("SELECT type, data FROM audit_logs WHERE type = 'manager_created_cli'");
    assert.deepEqual(rows, [{ type: "manager_created_cli", data: { user_id: id } }]);
  });

  it("쉬운 PIN, 빈 이름, 쓰고 있는 이름은 받지 않는다", async () => {
    await createManager(pool, "박책임", "482913");
    await assert.rejects(createManager(pool, "박책임", "482913"), /이미 있어요/);
    await assert.rejects(createManager(pool, "이책임", "123456"), ManagerError);
    await assert.rejects(createManager(pool, "이책임", "12345"), ManagerError);
    await assert.rejects(createManager(pool, "  ", "482913"), ManagerError);
    assert.equal((await listManagers(pool)).length, 1);
  });

  it("PIN 없이 만들면(pos setup) 고르기에 나오지 않고, reset-pin으로 정한다", async () => {
    const id = await createManager(pool, "manager@example.com", null);
    assert.deepEqual((await browser().get("/api/pin/staff")).body.staff, []);
    assert.deepEqual(await listManagers(pool), [{ id, name: "manager@example.com", hasPin: false, locked: false }]);
    await resetManagerPin(pool, id);
    assert.equal((await browser().get("/api/pin/staff")).body.staff.length, 1);
  });
});

describe("설치 마법사의 도우미가 쓰는 앱 DB", () => {
  it("구조를 맞추고 첫 책임자를 만들고, PIN이 있는 책임자가 있는지 본다", async () => {
    const app = openAppDb(db.url);
    try {
      assert.deepEqual(await app.migrate(), []); // 시험 DB는 이미 맞춰져 있다.
      await app.createManager("박책임", "482913");
      assert.deepEqual((await app.managers()).map((m) => m.hasPin), [true]);
    } finally {
      await app.close();
    }
  });
});

describe("책임자의 PIN 다시 정하기", () => {
  it("유일한 책임자가 잠겨도 임시 PIN으로 풀린다. 열린 세션은 끝나고 기록이 남는다", async () => {
    const id = await createManager(pool, "박책임", "482913");
    const [open, other] = [browser(), browser()];
    await open.post("/api/pin/login", { userId: id, pin: "482913" });
    for (let i = 0; i < 5; i++) await other.post("/api/pin/login", { userId: id, pin: "000000" });
    assert.equal((await listManagers(pool))[0]!.locked, true);
    const pin = await resetManagerPin(pool, id);
    assert.equal(weakPinReason(pin), null);
    assert.equal((await open.get("/api/me")).body.state, "pin_required");
    assert.equal((await other.post("/api/pin/login", { userId: id, pin })).status, 200);
    assert.equal((await other.get("/api/me")).body.pin.mustChange, true);
    const log = (await pool.query("SELECT actor, data FROM audit_logs WHERE type = 'pin_reset'")).rows;
    assert.deepEqual(log, [{ actor: null, data: { user_id: id, by: "cli" } }]);
    assert.equal((await pool.query("SELECT 1 FROM notifications WHERE resolved_at IS NULL")).rowCount, 0);
    // PIN은 해시로만 있다
    const { rows } = await pool.query<{ pin_hash: string }>("SELECT pin_hash FROM users");
    assert.ok(!rows[0]!.pin_hash.includes(pin) && (await verifyPin(pin, rows[0]!.pin_hash)));
  });

  it("담당자나 사용 중지한 책임자에게는 주지 않는다", async () => {
    await pool.query("INSERT INTO users(tailscale_login, display_name, role, status) VALUES ('main-pc:1', '담당', 'staff', 'active'), ('main-pc:2', '중지', 'manager', 'disabled')");
    for (const id of [1, 2, 99]) await assert.rejects(resetManagerPin(pool, id), ManagerError);
  });
});
