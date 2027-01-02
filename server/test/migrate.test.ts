import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { listManagers, resetManagerPin } from "../src/manager.js";
import { defaultMigrationsDir, listMigrations, migrate, pendingMigrations } from "../src/migrate.js";
import { createTestDb } from "./helpers/db.js";

let db: Awaited<ReturnType<typeof createTestDb>>;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

describe("마이그레이션", () => {
  it("모두 적용되고 다시 실행해도 아무것도 하지 않는다", async () => {
    assert.deepEqual(await pendingMigrations(db.pool), []);
    assert.deepEqual(await migrate(db.pool), []);
    const { rows } = await db.pool.query<{ version: string }>("SELECT version FROM schema_migrations ORDER BY version");
    assert.deepEqual(
      rows.map((r) => r.version),
      listMigrations().map((m) => m.version),
    );
  });

  it("필요한 표가 있다", async () => {
    const { rows } = await db.pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'",
    );
    const names = new Set(rows.map((r) => r.table_name));
    for (const t of ["users", "devices", "customers", "products", "provisions", "visits", "approvals", "audit_logs", "notifications", "backup_runs", "backup_time", "today_settings", "device_invites", "counter_days", "counter_visitors", "counter_lines", "counter_ops"]) {
      assert.ok(names.has(t), `${t} 표가 없어요`);
    }
  });

  it("메인 PC는 한 줄뿐이고, 같은 키로는 한 대만 등록된다", async () => {
    const { rows } = await db.pool.query("SELECT kind, name, status FROM devices");
    assert.deepEqual(rows, [{ kind: "main", name: "메인 PC", status: "active" }]);
    await assert.rejects(db.pool.query("INSERT INTO devices(kind, name) VALUES ('main', '또')"), /devices_one_main/);
    const add = (key: string) => db.pool.query("INSERT INTO devices(kind, name, public_key, key_id) VALUES ('shared', 'x', 'k', $1)", [key]);
    await add("a");
    await assert.rejects(add("a"), /devices_key/);
    // 키 없는 등록, 모르는 종류, 책임자를 고르지 않은 '책임자만' 링크, PIN이 남은 삭제한 직원은 없다
    await assert.rejects(db.pool.query("INSERT INTO devices(kind, name) VALUES ('shared', 'x')"), /devices_key_check/);
    await assert.rejects(db.pool.query("INSERT INTO devices(kind, name, public_key, key_id) VALUES ('office', 'x', 'k', 'b')"), /devices_kind_check/);
    await assert.rejects(db.pool.query("INSERT INTO device_invites(kind, name, token_hash, created_by, expires_at) VALUES ('managers', 'x', 't', 1, now())"), /device_invites_managers_check/);
    await assert.rejects(db.pool.query("INSERT INTO users(tailscale_login, status, pin_hash) VALUES ('x', 'deleted', 'h')"), /users_deleted_check/);
  });

  it("010까지의 DB(시험 PC)에서 올라간다: 예전 기기는 삭제로, 열린 세션은 끝, 기다리던 계정과 공용 계정은 사용 중지", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pos-mig-"));
    for (const m of listMigrations().filter((m) => m.version <= "010")) fs.copyFileSync(m.file, path.join(dir, path.basename(m.file)));
    const old = await createTestDb("", dir);
    try {
      const q = (sql: string) => old.pool.query(sql);
      await q(`INSERT INTO users(tailscale_login, display_name, role, status, shared_account, main_pc_only, pin_hash) VALUES
        ('boss@example.com', '책임자', 'manager', 'active', false, false, NULL), ('office@example.com', '사무실', 'staff', 'active', true, false, NULL),
        ('new@example.com', '새 사람', 'staff', 'pending', false, false, NULL), ('main-pc:4', '박전용', 'staff', 'active', false, true, 'h'),
        (NULL, '옛 계정', 'staff', 'disabled', false, false, NULL)`);
      await q(`INSERT INTO devices(user_id, node_id, node_name, os, status, blocked, revoked_by, revoked_at) VALUES
        (1, 'nA', 'boss-pc', 'windows', 'active', false, NULL, NULL), (2, 'nB', 'main', 'windows', 'active', false, NULL, NULL),
        (3, 'nC', 'new-pc', 'windows', 'pending', false, NULL, NULL), (1, 'nD', 'lost', 'iOS', 'revoked', true, 1, '2026-12-01')`);
      await q("INSERT INTO pin_sessions(token_hash, user_id, device_id, ended_at, end_reason) VALUES ('t1', 4, 2, NULL, NULL), ('t2', 4, 2, now(), 'not_shared')");
      await q(`INSERT INTO audit_logs(type, actor, data) VALUES ('pin_reset', 'boss@example.com', '{"user_id": 4}'), ('approveUser', 'old-admin', '{"user_id": "abc"}')`);
      await q("INSERT INTO notifications(kind) VALUES ('pending_user'), ('idle_device'), ('pin_locked')");
      await q("UPDATE users SET pin_failed = 5, pin_locked_at = '2026-12-20T00:00:00Z' WHERE id = 4");
      assert.deepEqual(await migrate(old.pool), listMigrations().map((m) => m.version).filter((v) => v > "010"));
      // 잠겨 있던 직원은 남은 PC(메인 PC)에서 잠긴 채다.
      assert.deepEqual((await q("SELECT t.user_id::int, d.kind, t.failed, t.locked_at FROM pin_tries t JOIN devices d ON d.id = t.device_id")).rows, [
        { user_id: 4, kind: "main", failed: 5, locked_at: new Date("2026-12-20T00:00:00Z") },
      ]);
      assert.deepEqual((await q("SELECT display_name, status FROM users ORDER BY id")).rows.map((r) => [r.display_name, r.status]), [
        ["책임자", "active"],
        ["사무실", "disabled"],
        ["새 사람", "disabled"],
        ["박전용", "active"],
        ["옛 계정", "disabled"],
      ]);
      const { rows } = await q("SELECT kind, name, status, stopped_at IS NOT NULL AS stopped FROM devices ORDER BY id");
      assert.deepEqual(rows.map((r) => Object.values(r)), [
        ["shared", "boss-pc", "deleted", true],
        ["shared", "main", "deleted", true],
        ["shared", "new-pc", "deleted", true],
        ["shared", "lost", "deleted", true],
        ["main", "메인 PC", "active", false],
      ]);
      assert.deepEqual((await q("SELECT end_reason FROM pin_sessions ORDER BY id")).rows.map((r) => r.end_reason), ["access_changed", "not_shared"]);
      assert.deepEqual((await q("SELECT kind FROM notifications WHERE resolved_at IS NULL")).rows, [{ kind: "pin_locked" }]);
      // 있던 감사 기록에는 지금 이름을 채워 둔다. 그 뒤로는 이름을 바꿔도 그대로다.
      assert.deepEqual((await q("SELECT actor_name, target_name FROM audit_logs ORDER BY id")).rows, [
        { actor_name: "책임자", target_name: "박전용" },
        { actor_name: null, target_name: null },
      ]);
      // PIN이 없던 책임자는 메인 PC의 명령으로 정한다.
      const [boss] = await listManagers(old.pool);
      assert.deepEqual(boss, { id: 1, name: "책임자", hasPin: false, locked: false });
      assert.match(await resetManagerPin(old.pool, boss!.id), /^\d{6}$/);
    } finally {
      await old.drop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("마이그레이션 파일에 자동 삭제 장치(트리거·DELETE)가 없다", () => {
    for (const f of fs.readdirSync(defaultMigrationsDir)) {
      const sql = fs.readFileSync(path.join(defaultMigrationsDir, f), "utf8").replace(/--.*$/gm, "");
      assert.doesNotMatch(sql, /\bDELETE\s+FROM\b|\bCREATE\s+(OR\s+REPLACE\s+)?TRIGGER\b|\bTRUNCATE\b/i, f);
    }
  });

  it("제공 비고 열이 없던 때의 DB(예전 백업을 되살린 것)도 마이그레이션하면 비고가 빈 글자로 채워진다", async () => {
    // 008 이전 모양으로 되돌린 뒤 옛 제공 기록을 넣는다(가짜 이름).
    await db.pool.query("ALTER TABLE provisions DROP COLUMN note");
    await db.pool.query("DELETE FROM schema_migrations WHERE version = '008'");
    await db.pool.query("INSERT INTO provisions(customer_name, total, provided_at) VALUES ('박구름', 3, now())");
    assert.deepEqual(await migrate(db.pool), ["008"]);
    const { rows } = await db.pool.query<{ note: string }>("SELECT note FROM provisions");
    assert.deepEqual(rows, [{ note: "" }]);
  });

  it("받는 사람 칸이 없던 때의 알림(#47)은 그대로 책임자 모두의 알림으로 남는다", async () => {
    // 009·010 이전 모양으로 되돌린다.
    await db.pool.query("DROP TABLE today_settings");
    await db.pool.query("ALTER TABLE notifications DROP CONSTRAINT notifications_user_kind_check, DROP COLUMN user_id");
    await db.pool.query("DROP INDEX IF EXISTS notifications_one_per_request, notifications_user_open");
    await db.pool.query("DELETE FROM schema_migrations WHERE version IN ('009', '010')");
    await db.pool.query("INSERT INTO notifications(kind, detail) VALUES ('pending_approval', '{\"approvalId\":1}'), ('pin_locked', '{}')");
    assert.deepEqual(await migrate(db.pool), ["009", "010"]);
    const { rows } = await db.pool.query("SELECT kind, user_id FROM notifications ORDER BY id");
    assert.deepEqual(rows, [
      { kind: "pending_approval", user_id: null },
      { kind: "pin_locked", user_id: null },
    ]);
  });

  it("같은 번호의 마이그레이션 파일이 둘이면 거절", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pos-mig-"));
    try {
      fs.writeFileSync(path.join(dir, "001_first.sql"), "SELECT 1;");
      fs.writeFileSync(path.join(dir, "001_second.sql"), "SELECT 1;");
      assert.throws(() => listMigrations(dir), /001/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
