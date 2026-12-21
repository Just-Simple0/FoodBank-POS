import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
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
    for (const t of ["users", "devices", "customers", "products", "provisions", "visits", "approvals", "audit_logs", "notifications", "backup_runs", "today_settings"]) {
      assert.ok(names.has(t), `${t} 표가 없어요`);
    }
  });

  it("해제되지 않은 기기 행은 노드마다 하나", async () => {
    await db.pool.query("INSERT INTO users(tailscale_login) VALUES ('a@example.com')");
    await db.pool.query("INSERT INTO devices(user_id, node_id, status) VALUES (1, 'nA', 'active')");
    await assert.rejects(db.pool.query("INSERT INTO devices(user_id, node_id, status) VALUES (1, 'nA', 'pending')"));
    await db.pool.query("UPDATE devices SET status = 'revoked' WHERE node_id = 'nA'");
    await db.pool.query("INSERT INTO devices(user_id, node_id, status) VALUES (1, 'nA', 'active')");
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
