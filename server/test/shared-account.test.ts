import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app.js";
import type { Pool } from "../src/db.js";
import { accountKind, createManager, managerPins, registerSharedAccount, setFirstPin, SHARED_NAME } from "../src/manager.js";
import { openAppDb } from "../src/ops/app-db.js";
import { verifyPin } from "../src/pin.js";
import request from "supertest";
import { createTestDb } from "./helpers/db.js";
import { FakeTailnet, PEER_HEADER, peerFromHeader } from "./helpers/fake.js";

/** 메인 PC의 설치·준비 명령이 만드는 공용 계정과 첫 책임자의 PIN. 계정과 PIN은 예시 값. */

const MANAGER = "manager@example.com";
const OFFICE = "office@example.com";
const PIN = "482915";
const DNS = "main-pc.example.ts.net";

let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: Pool;
const tailnet = new FakeTailnet();
let app: ReturnType<typeof createApp>;

before(async () => {
  db = await createTestDb();
  pool = db.pool;
  app = createApp({ pool, whois: tailnet, maxDevicesPerUser: 3, publicHosts: [DNS], remoteAddressOf: peerFromHeader });
});
after(() => db?.drop());

const me = (ip: string) => request(app).get("/api/me").set("Host", DNS).set(PEER_HEADER, ip);
const user = async (login: string) => (await pool.query("SELECT * FROM users WHERE tailscale_login = $1", [login])).rows[0];
const logs = async (id: number) => (await pool.query("SELECT type, actor, data FROM audit_logs WHERE data->>'user_id' = $1::text ORDER BY id", [id])).rows;

describe("설치할 때 정하는 공용 계정과 PIN", () => {
  it("설치 직후 사무실 PC에서 책임자를 골라 PIN으로 들어간다", async () => {
    const app2 = openAppDb(db.url);
    try {
      await app2.createManager(MANAGER, "책임 예시");
      assert.equal(await app2.accountKind(OFFICE), "new");
      assert.equal(await app2.setFirstPin(MANAGER, PIN), "set");
      assert.equal(await app2.registerShared(OFFICE), "shared");
      assert.equal(await app2.accountKind(OFFICE), "shared");
    } finally {
      await app2.close();
    }
    const u = await user(OFFICE);
    assert.deepEqual([u.role, u.status, u.shared_account, u.display_name, u.pin_hash], ["staff", "active", true, SHARED_NAME, null]);
    assert.deepEqual((await logs(u.id)).map((l) => [l.type, l.actor]), [["user_approved", null], ["account_shared", null]]);

    const ip = tailnet.addDevice(OFFICE);
    const r = await me(ip);
    assert.equal(r.body.state, "pin_required");
    const users = await request(app).get("/api/pin/staff").set("Host", DNS).set(PEER_HEADER, ip);
    const m = await user(MANAGER);
    assert.deepEqual(users.body.staff?.map((x: { id: number }) => x.id), [m.id], JSON.stringify(users.body));
    // 본인이 정한 PIN이라 바로 쓴다(임시 PIN이 아님).
    assert.equal(m.pin_must_change, false);
    assert.ok(await verifyPin(PIN, m.pin_hash));
    assert.deepEqual((await logs(m.id)).map((l) => l.type), ["manager_created_cli", "pin_changed"]);
  });

  it("다시 불러도 그대로고 기록도 늘지 않는다", async () => {
    const u = await user(OFFICE);
    const n = (await logs(u.id)).length;
    assert.equal(await registerSharedAccount(pool, OFFICE), "shared");
    assert.equal((await logs(u.id)).length, n);
  });

  it("승인을 기다리던 계정은 담당자로 승인하고, 기다리던 기기와 알림을 처리한다", async () => {
    const login = "waiting@example.com";
    for (let i = 0; i < 4; i++) assert.equal((await me(tailnet.addDevice(login))).body.state, "pending_user");
    assert.equal(await registerSharedAccount(pool, login), "shared");
    const u = await user(login);
    assert.deepEqual([u.role, u.status, u.shared_account], ["staff", "active", true]);
    const { rows: devices } = await pool.query("SELECT DISTINCT status FROM devices WHERE user_id = $1", [u.id]);
    assert.deepEqual(devices, [{ status: "active" }]);
    const { rows: open } = await pool.query("SELECT 1 FROM notifications WHERE kind = 'pending_user' AND resolved_at IS NULL AND detail->>'user_id' = $1::text", [u.id]);
    assert.equal(open.length, 0);
  });

  it("쓰던 담당자 계정을 공용으로 정하면 PIN을 지우고, 한도 때문에 기다리던 기기를 등록한다", async () => {
    const { rows } = await pool.query("INSERT INTO users(tailscale_login, display_name, role, status, pin_hash) VALUES ('staff@example.com', '담당 예시', 'staff', 'active', 'x') RETURNING id");
    await pool.query("INSERT INTO devices(user_id, node_id, node_name, os, status) VALUES ($1, 'nWAIT', 'pc-w', 'windows', 'pending'), ($1, 'nBLOCK', 'pc-b', 'windows', 'revoked')", [rows[0].id]);
    assert.equal(await registerSharedAccount(pool, "staff@example.com"), "shared");
    assert.equal((await user("staff@example.com")).pin_hash, null);
    const { rows: d } = await pool.query("SELECT node_id, status FROM devices WHERE user_id = $1 ORDER BY node_id", [rows[0].id]);
    assert.deepEqual(d, [{ node_id: "nBLOCK", status: "revoked" }, { node_id: "nWAIT", status: "active" }]);
  });

  it("책임자 계정, 사용 중지된 계정, 앱이 받지 않는 이름은 바꾸지 않는다", async () => {
    assert.equal(await registerSharedAccount(pool, MANAGER), "manager");
    assert.equal((await user(MANAGER)).shared_account, false);
    await pool.query("INSERT INTO users(tailscale_login, display_name, role, status) VALUES ('off@example.com', '', 'staff', 'disabled')");
    assert.equal(await registerSharedAccount(pool, "off@example.com"), "disabled");
    assert.equal((await user("off@example.com")).status, "disabled");
    for (const bad of ["", "tagged-devices", "main-pc:3", "a b@example.com"]) {
      assert.equal(await registerSharedAccount(pool, bad), "bad");
      assert.equal(await accountKind(pool, bad), "bad");
      assert.equal(await user(bad), undefined);
    }
  });

  it("첫 PIN: 쉬운 PIN은 거절, 이미 있으면 바꾸지 않고, 책임자에게만", async () => {
    const before = (await user(MANAGER)).pin_hash;
    await assert.rejects(setFirstPin(pool, MANAGER, "123456"), /이어지는/);
    await assert.rejects(setFirstPin(pool, MANAGER, "12345"), /6자리/);
    assert.equal(await setFirstPin(pool, MANAGER, "739164"), "exists");
    assert.equal((await user(MANAGER)).pin_hash, before);
    assert.equal(await setFirstPin(pool, OFFICE, "739164"), "missing");
    assert.equal(await setFirstPin(pool, "none@example.com", "739164"), "missing");
    await createManager(pool, "second@example.com", "둘째 예시");
    assert.deepEqual(await managerPins(pool), [
      { login: MANAGER, name: "책임 예시", hasPin: true },
      { login: "second@example.com", name: "둘째 예시", hasPin: false },
    ]);
  });
});
