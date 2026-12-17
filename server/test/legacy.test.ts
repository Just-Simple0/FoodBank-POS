import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import request from "supertest";
import { createApp } from "../src/app.js";
import type { Pool } from "../src/db.js";
import { ISSUE_TEXT, issueLine, LegacyImportError, legacyDay, readCollection, when } from "../src/legacy/data.js";
import { isFakeExport, writeFakeExport } from "../src/legacy/fake.js";
import { importLegacy, type LegacyImportResult } from "../src/legacy/import.js";
import { verifyLegacy } from "../src/legacy/verify.js";
import { createTestDb } from "./helpers/db.js";
import { FakeTailnet } from "./helpers/fake.js";

// 예전 앱 데이터 옮기기. 데이터는 모두 legacy/fake.ts가 지어낸 가짜다(테스트N, 가짜주소, example.com, 문서용 IP).
const NOW = new Date("2026-12-17T01:00:00Z");
const tmpDirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "pos-legacy-"));
  tmpDirs.push(d);
  return d;
}
function fakeDir(): string {
  const d = path.join(tmp(), "export");
  writeFakeExport(d);
  return d;
}
after(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

describe("예전 값 읽기", () => {
  it("시각의 여러 모양을 읽는다", () => {
    const iso = "2025-06-01T00:00:00.000Z";
    assert.equal(when({ __ts: iso })?.toISOString(), iso);
    assert.equal(when(iso)?.toISOString(), iso);
    assert.equal(when(1748736000000)?.toISOString(), iso);
    assert.equal(when(1748736000)?.toISOString(), iso);
    assert.equal(when({ _seconds: 1748736000, _nanoseconds: 500_000_000 })?.toISOString(), "2025-06-01T00:00:00.500Z");
    assert.equal(when({ seconds: 1748736000, nanoseconds: 0 })?.toISOString(), iso);
    for (const bad of [null, undefined, "", "2025-06-01", "어제", 0, -5, Number.NaN, {}, { __ts: "아님" }, []]) assert.equal(when(bad), null);
  });

  it("예전 날짜 키를 읽는다", () => {
    assert.equal(legacyDay("2025-06-02"), "2025-06-02");
    assert.equal(legacyDay("2025.6.2"), "2025-06-02");
    assert.equal(legacyDay("2025.06.02."), "2025-06-02");
    assert.equal(legacyDay("20250602"), "2025-06-02");
    assert.equal(legacyDay(20250602), "2025-06-02");
    for (const bad of ["2025-02-30", "19990101", "21010101", "250602", "날짜아님", "", null, 2025, {}]) assert.equal(legacyDay(bad), null);
  });

  it("읽을 수 없는 줄은 줄 번호만 알리고 멈춘다", () => {
    const d = tmp();
    fs.writeFileSync(path.join(d, "customers.jsonl"), '{"_id":"a"}\n\n{"_id": 테스트 010-0000-0000\n');
    assert.throws(() => readCollection(d, "customers"), (e: Error) => e instanceof LegacyImportError && e.message === "customers.jsonl 3번째 줄을 읽을 수 없어요.");
    fs.writeFileSync(path.join(d, "products.jsonl"), '{"name":"라면"}\n');
    assert.throws(() => readCollection(d, "products"), /1번째 줄에 문서 이름/);
    assert.deepEqual(readCollection(d, "없는파일"), []);
  });

  it("보고서의 확인할 것 이름마다 설명이 있다", () => {
    for (const [k, v] of Object.entries(ISSUE_TEXT)) assert.ok(v.length > 0, k);
    assert.equal(issueLine("provisions.total_over_limit", 2), "합계가 30점을 넘음 (provisions.total_over_limit): 2");
    assert.equal(issueLine("모르는.이름", 1), "모르는.이름: 1");
  });
});

describe("가짜 내보내기로 옮기고 맞춰 보기", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let pool: Pool;
  let dir: string;
  let result: LegacyImportResult;
  const visitsOf = async (legacyId: string) =>
    (
      await pool.query<{ day: string; source: string }>(
        `SELECT v.visit_date::text AS day, v.source FROM visits v JOIN customers c ON c.id = v.customer_id WHERE c.legacy_id = $1 ORDER BY 1`,
        [legacyId],
      )
    ).rows;

  before(async () => {
    db = await createTestDb();
    pool = db.pool;
    // pos setup이 만든 첫 관리자 계정은 빈 DB로 본다.
    await pool.query("INSERT INTO users(tailscale_login, display_name, role, status, approved_at) VALUES ('manager@example.com', '관리 나', 'manager', 'active', now())");
    dir = fakeDir();
    result = await importLegacy(pool, dir, NOW);
  });
  after(async () => {
    await db.drop();
  });

  it("가짜 내보내기라는 표시가 있다", () => {
    assert.equal(isFakeExport(dir), true);
    assert.throws(() => writeFakeExport(dir), LegacyImportError);
  });

  it("넣은 개수와 모르는 컬렉션을 알린다", () => {
    const c = result.counts;
    assert.equal(c.customers, 31);
    assert.equal(c.products, 5);
    assert.equal(c.provisions, 17);
    assert.equal(c.users, 4);
    assert.equal(c.approvals, 2);
    assert.deepEqual(result.unknownFiles, ["newCollection"]);
    assert.equal(result.issues["provisions.no_time_skipped"]?.count, 1);
    assert.deepEqual(result.issues["products.bad_price_skipped"]?.samples, ["products:4", "products:6"]);
  });

  it("확인 도구가 모두 맞다고 한다", async () => {
    const checks = await verifyLegacy(pool, dir, { sample: 100, random: () => 0, now: NOW });
    const bad = checks.filter((x) => !x.ok && !x.info);
    assert.deepEqual(bad, []);
    assert.ok(checks.length >= 10);
  });

  it("예전 앱이 UTC 날짜로 적은 방문은 제공 날짜(한국 시각)에 하나로 맞춘다", async () => {
    const c16 = (await pool.query<{ legacy_id: string }>("SELECT legacy_id FROM customers WHERE name = '테스트16'")).rows[0]!.legacy_id;
    assert.deepEqual(await visitsOf(c16), [{ day: "2025-06-03", source: "legacy_visits" }]);
    assert.equal(result.issues["visits.customer_map_utc_day_merged"]?.count, 1);
  });

  it("제공은 있는데 방문이 빠졌으면 제공 날짜로 방문을 채운다", async () => {
    const c19 = (await pool.query<{ legacy_id: string }>("SELECT legacy_id FROM customers WHERE name = '테스트19'")).rows[0]!.legacy_id;
    assert.deepEqual(await visitsOf(c19), [{ day: "2025-06-05", source: "legacy_provision" }]);
    assert.equal(result.issues["visits.restored_from_provision"]?.count, 4);
    // 제공이 있는 날에는 모두 방문이 있다.
    const { rows } = await pool.query(
      `SELECT p.id FROM provisions p
        WHERE p.customer_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM visits v WHERE v.customer_id = p.customer_id AND v.visit_date = (p.provided_at AT TIME ZONE 'Asia/Seoul')::date)`,
    );
    assert.deepEqual(rows, []);
  });

  it("처리 안 된 예전 승인 요청은 취소됨으로 닫는다", async () => {
    const { rows } = await pool.query<{ type: string; status: string; target_id: number | null }>("SELECT type, status, target_id FROM approvals ORDER BY id");
    assert.deepEqual(rows, [
      { type: "legacy_customer_update", status: "cancelled", target_id: null },
      { type: "legacy_customer_add", status: "cancelled", target_id: null },
    ]);
    assert.equal(result.issues["approvals.marked_approved_in_old_app"]?.count, 1);
  });

  it("예전 계정은 접속할 수 없고 계정 목록·변경에서 보이지 않는다", async () => {
    const { rows } = await pool.query<{ id: number; tailscale_login: string | null; status: string }>(
      "SELECT id, tailscale_login, status FROM users WHERE legacy_uid IS NOT NULL",
    );
    assert.equal(rows.length, 4);
    assert.ok(rows.every((u) => u.tailscale_login === null && u.status === "disabled"));

    const net = new FakeTailnet();
    const app = createApp({ pool, whois: net, identityMode: "serve", maxDevicesPerUser: 3, logError: () => undefined, now: () => NOW, holidays: async () => [] });
    const ip = net.addDevice("manager@example.com");
    const as = (r: request.Test) => r.set("X-Forwarded-For", ip).set("Tailscale-User-Login", "manager@example.com");
    const list = await as(request(app).get("/api/admin/users"));
    assert.equal(list.status, 200);
    assert.deepEqual(
      list.body.users.map((u: { login: string }) => u.login),
      ["manager@example.com"],
    );
    for (const p of [
      as(request(app).patch(`/api/admin/users/${rows[0]!.id}`)).send({ status: "active" }),
      as(request(app).post(`/api/admin/users/${rows[0]!.id}/approve`)).send({ role: "staff" }),
    ]) {
      assert.equal((await p).status, 404);
    }
    assert.equal((await pool.query("SELECT 1 FROM users WHERE legacy_uid IS NOT NULL AND status <> 'disabled'")).rowCount, 0);
  });

  it("보고서에는 이름·전화·주소·메일이 없다", () => {
    const text = JSON.stringify(result);
    for (const s of ["테스트", "010", "가짜주소", "example.com", "900101-1000000"]) assert.ok(!text.includes(s), s);
  });

  it("이미 옮긴 DB에는 다시 넣지 않는다", async () => {
    await assert.rejects(importLegacy(pool, dir, NOW), (e: Error) => e instanceof LegacyImportError && /이미/.test(e.message));
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM customers")).rows[0].n, 31);
  });
});

describe("옮기다 멈추면 아무것도 남기지 않는다", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  before(async () => {
    db = await createTestDb();
  });
  after(async () => {
    await db.drop();
  });

  it("읽을 수 없는 줄이 있으면 넣지 않는다", async () => {
    const dir = fakeDir();
    fs.appendFileSync(path.join(dir, "approvals.jsonl"), "깨진 줄\n");
    await assert.rejects(importLegacy(db.pool, dir, NOW), /approvals.jsonl 3번째 줄/);
    for (const t of ["users", "customers", "products", "provisions", "visits", "audit_logs"]) {
      assert.equal((await db.pool.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n, 0, t);
    }
  });

  it("중간에 DB 오류가 나도 앞서 넣은 것을 되돌린다", async () => {
    const dir = fakeDir();
    // 같은 예전 고객 문서가 두 번 있으면 legacy_id UNIQUE에 걸린다(고객을 넣은 뒤라 사용자·상품은 이미 들어간 상태).
    const line = fs.readFileSync(path.join(dir, "customers.jsonl"), "utf8").split("\n")[0]!;
    fs.appendFileSync(path.join(dir, "customers.jsonl"), line + "\n");
    await assert.rejects(importLegacy(db.pool, dir, NOW));
    for (const t of ["users", "login_events", "customers", "products", "category_policies"]) {
      assert.equal((await db.pool.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n, 0, t);
    }
    // 되돌린 뒤에는 그대로 다시 옮길 수 있다.
    const ok = await importLegacy(db.pool, fakeDir(), NOW);
    assert.equal(ok.counts.customers, 31);
  });

  it("내보내기 폴더가 아니면 멈춘다", async () => {
    await assert.rejects(importLegacy(db.pool, tmp(), NOW), /manifest.json/);
    await assert.rejects(importLegacy(db.pool, path.join(tmp(), "없음"), NOW), /폴더가 없어요/);
  });
});
