import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import request from "supertest";
import { createApp } from "../src/app.js";
import type { Pool } from "../src/db.js";
import { ISSUE_TEXT, issueLine, LegacyImportError, legacyDay, legacyPerson, readCollection, when } from "../src/legacy/data.js";
import { demoBarcode, demoExport, isDemoExport, isFakeExport, writeDemoExport, writeFakeExport } from "../src/legacy/fake.js";
import { importLegacy, type LegacyImportResult } from "../src/legacy/import.js";
import { demoConfirmProblem, demoInstallProblem, practiceProblem, testInstallMarked } from "../src/legacy/practice.js";
import { isEan13 } from "../src/points.js";
import { verifyLegacy } from "../src/legacy/verify.js";
import { createTestDb } from "./helpers/db.js";
import { signIn } from "./helpers/fake.js";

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
/** 파일을 일부러 고친 뒤 manifest 건수를 파일에 맞춘다(건수 확인 말고 다른 검사를 보려고). */
function syncManifest(dir: string, fake = true): void {
  const counts: Record<string, number> = {};
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl"))) {
    counts[f.slice(0, -6)] = fs.readFileSync(path.join(dir, f), "utf8").split("\n").filter((l) => l.trim()).length;
  }
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(fake ? { fake: true, counts } : { counts }));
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

  it("전화 칸을 읽고, 새 칸에 다 담지 못한 글은 적힌 그대로 비고에 남긴다", () => {
    const read = (c: Record<string, unknown>) => {
      const p = legacyPerson({ _id: "x", ...c }, "2026-12-30");
      return [p.phones.primary, p.phones.secondary, p.note];
    };
    // 고쳐 읽을 수 있는 것: 엑셀에서 앞의 0이 빠진 휴대번호(숫자, 글자), +82
    for (const v of [1000000001, "1000000001", "10-0000-0001", "+82 10-0000-0001", "+821000000001", "821000000001", "82-10-0000-0001", "+82 (0)10-0000-0001", "(010) 0000-0001", "010.0000.0001"])
      assert.deepEqual(read({ phonePrimary: v }), ["01000000001", null, ""], String(v));
    assert.deepEqual(read({ phone: "+82 2-000-0001" }), ["020000001", null, ""]);
    // 어느 번호인지 정할 수 없는 것은 그대로 남긴다
    for (const v of ["421-0000", "1588-0000", "4210000", "010-0000-000"]) assert.deepEqual(read({ phonePrimary: v }), [null, null, `[예전 앱에 적힌 것] 전화 ${v}`], v);
    assert.deepEqual(read({ phonePrimary: "010-0000-0001 (딸)", note: "계단 있음" }), ["01000000001", null, "계단 있음\n[예전 앱에 적힌 것] 전화 010-0000-0001 (딸)"]);
    assert.deepEqual(read({ phone: "010-0000-0001, 010-0000-0002, 010-0000-0003" }), ["01000000001", "01000000002", "[예전 앱에 적힌 것] 전화 010-0000-0001, 010-0000-0002, 010-0000-0003"]);
    assert.deepEqual(read({ phonePrimary: "010-0000-0001", phoneSecondary: "421-0000", phone: "421-0000" }), ["01000000001", null, "[예전 앱에 적힌 것] 전화 421-0000"]);
    // 예전 앱이 보이려고 나눠 적은 서울 번호는 전화 칸에 들어가면 그만이다
    assert.deepEqual(read({ phonePrimary: "01000000001", phoneSecondary: "0200000001", phone: "010-0000-0001 / 02-000-00001" }), ["01000000001", "0200000001", ""]);
    // 붙임표 없이 적은 안심번호는 주민번호가 아니다. 모양이 다른 붙임표와 전각 숫자도 읽는다
    assert.equal(read({ phone: "050700000001" })[2], "[예전 앱에 적힌 것] 전화 050700000001");
    assert.deepEqual(read({ phone: "０１０–００００–０００１" }), ["01000000001", null, ""]);
    // 지역번호만 따로 적힌 칸이 다음 번호와 이어 붙지 않는다
    assert.deepEqual(read({ phone: "053 010-0000-0001" }), ["01000000001", null, "[예전 앱에 적힌 것] 전화 053 010-0000-0001"]);
    assert.deepEqual(read({ phoneSecondary: "053", phone: "010-0000-0001" }), ["01000000001", null, "[예전 앱에 적힌 것] 전화 053"]);
    assert.deepEqual(read({ phone: "+82 1588-0000" }), [null, null, "[예전 앱에 적힌 것] 전화 +82 1588-0000"]);
    // 생년월일 칸에 주민번호를 통째로 적은 것은 앞자리만 남긴다
    for (const [v, kept] of [["19500101-2000000", "19500101"], ["1950.01.01–2000000", "19500101"], ["500101.2000000", "500101"]]) assert.equal(read({ birth: v })[2], `[예전 앱에 적힌 것] 생년월일 ${kept}`);
    // 남길 것이 없는 것
    for (const v of [undefined, null, "", " ", "-", "없음", "010-0000-0001"]) assert.equal(read({ phonePrimary: v, phone: v })[2], "", String(v));
    // 주민번호처럼 보이는 글자는 비고에도 남기지 않는다
    assert.equal(read({ phonePrimary: "480312-2000000" })[2], "[예전 앱에 적힌 것] 전화");
    // 생년월일, 성별, 상태도 못 읽으면 그대로 남긴다
    assert.equal(read({ birth: "500101", gender: "모름", status: "보류" })[2], "[예전 앱에 적힌 것] 생년월일 500101, 성별 모름, 상태 보류");
    assert.equal(read({ birth: "1950.01.01", gender: "여", status: "지원" })[2], "");
  });

  it("읽을 수 없는 줄은 줄 번호만 알리고 멈춘다", () => {
    const d = tmp();
    fs.writeFileSync(path.join(d, "customers.jsonl"), '{"_id":"a"}\n\n{"_id": 테스트 010-0000-0000\n');
    assert.throws(() => readCollection(d, "customers"), (e: Error) => e instanceof LegacyImportError && e.message === "customers.jsonl 3번째 줄을 읽을 수 없어요.");
    fs.writeFileSync(path.join(d, "products.jsonl"), '{"name":"라면"}\n');
    assert.throws(() => readCollection(d, "products"), /1번째 줄에 문서 이름/);
    assert.throws(() => readCollection(d, "없는파일"), /없는파일.jsonl이 없어요/);
  });

  it("연습할 수 있는 DB를 가린다", () => {
    const ok = { fromShell: true, dbName: "pos_legacy_practice", installedUrl: null };
    assert.equal(practiceProblem(ok), null);
    assert.match(practiceProblem({ ...ok, fromShell: false }) ?? "", /설정 파일/);
    assert.match(practiceProblem({ ...ok, dbName: "foodbank_pos" }) ?? "", /실제 서버 DB/);
    assert.match(practiceProblem({ ...ok, dbName: "pos_legacy" }) ?? "", /_practice로 끝나야/);
    assert.match(practiceProblem({ ...ok, installedUrl: "unreadable" }) ?? "", /읽지 못해/);
    assert.match(practiceProblem({ ...ok, installedUrl: "postgres://pos:x@127.0.0.1:5432/pos_legacy_practice" }) ?? "", /같아요/);
    assert.equal(practiceProblem({ ...ok, installedUrl: "postgres://pos:x@127.0.0.1:5432/foodbank_pos" }), null);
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
    assert.equal(c.provisions, 18);
    assert.deepEqual(result.issues["provisions.item_sum_too_big_skipped"]?.samples, ["provisions:18"]);
    assert.equal(c.users, 4);
    // 예전 로그인 기록은 옮기지 않고 개수만 남긴다(예전 도구로 내보낸 폴더에만 있다).
    assert.equal(c.login_events, undefined);
    assert.equal(c["not_imported.users__logins"], 5);
    assert.equal(c.approvals, 2);
    assert.deepEqual(result.unknownFiles, ["newCollection"]);
    assert.equal(result.issues["provisions.no_time_skipped"]?.count, 1);
    assert.deepEqual(result.issues["products.bad_price_skipped"]?.samples, ["products:4", "products:6", "products:8"]);
    // 보고서의 확인할 것은 모두 설명이 있고, 안내서 표에도 있다.
    const guide = fs.readFileSync(new URL("../../docs/migration.md", import.meta.url), "utf8");
    for (const k of Object.keys(result.issues)) assert.ok(ISSUE_TEXT[k], `설명 없음: ${k}`);
    for (const k of Object.keys(ISSUE_TEXT)) assert.ok(guide.includes(`| \`${k}\` |`), `안내서에 없음: ${k}`);
  });

  it("같은 uid 계정은 하나만 넣고, 예전 로그인 기록은 옮기지 않는다", async () => {
    assert.deepEqual(result.issues["users.same_uid_skipped"]?.samples, ["users:5"]);
    const { rows } = await pool.query<{ legacy_uid: string; display_name: string }>(
      "SELECT legacy_uid, display_name FROM users WHERE legacy_uid IS NOT NULL ORDER BY legacy_uid",
    );
    assert.deepEqual(rows, [
      { legacy_uid: "uidBoss", display_name: "관리 나" },
      { legacy_uid: "uidMgr", display_name: "관리 라" },
      { legacy_uid: "uidNew", display_name: "신규 다" },
      { legacy_uid: "uidStaff", display_name: "직원 가" },
    ]);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM login_events")).rows[0].n, 0);
  });

  it("DB 칸을 넘는 수량·점수는 고치고 알린다", async () => {
    const { rows } = await pool.query<{ name: string; price: string; quantity: number }>(
      `SELECT i.name, i.price::text AS price, i.quantity FROM provision_items i JOIN provisions p ON p.id = i.provision_id
        WHERE p.legacy_id = 'pvDiff' ORDER BY i.id`,
    );
    assert.deepEqual(rows.slice(2), [
      { name: "라면", price: "2.0", quantity: 1 },
      { name: "휴지", price: "0.0", quantity: 1 },
    ]);
    assert.equal(result.issues["items.bad_quantity_set_to_1"]?.count, 2);
    assert.equal(result.issues["items.bad_price_set_to_0"]?.count, 2);
  });

  it("주민번호처럼 보이는 글자는 고객·승인 요청·기록 어디에도 남기지 않는다", async () => {
    const dump = JSON.stringify(
      (
        await pool.query(
          `SELECT (SELECT json_agg(c) FROM customers c) AS c, (SELECT json_agg(a) FROM approvals a) AS a, (SELECT json_agg(l) FROM audit_logs l) AS l,
                  (SELECT json_agg(p) FROM provisions p) AS p, (SELECT json_agg(i) FROM provision_items i) AS i`,
        )
      ).rows[0],
    );
    for (const s of ["900101-1000000", "900101 - 1000000", "9001011000000"]) assert.ok(!dump.includes(s), s);
    // 지운 자리의 겹친 띄어쓰기는 하나로.
    assert.deepEqual((await pool.query("SELECT changes FROM approvals WHERE legacy_id = 'a1'")).rows[0].changes, { note: { from: "", to: "확인 필요" } });
    // 바코드 칸(그 아래 값까지)과 상품 이름은 13자리여도 그대로 둔다.
    assert.deepEqual((await pool.query("SELECT data FROM audit_logs WHERE legacy_id = 'c2'")).rows[0].data.changes.barcode, { from: "8801234567890", to: "8801234567891" });
    assert.equal(
      (await pool.query("SELECT i.name FROM provision_items i JOIN provisions p ON p.id = i.provision_id WHERE p.legacy_id = 'pvBarcodeName'")).rows[0].name,
      "8801234567890",
    );
    assert.equal(result.issues["provisions.rrn_like_text_removed"], undefined);
    assert.equal((await pool.query("SELECT category FROM customers WHERE name = '테스트25'")).rows[0].category, "독거어르신");
    assert.equal(result.issues["customers.rrn_like_text_removed"]?.count, 2);
    assert.equal(result.issues["approvals.rrn_like_text_removed"]?.count, 1);
    assert.equal(result.issues["audit_logs.rrn_like_text_removed"]?.count, 1);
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
    assert.equal(result.issues["visits.restored_from_provision"]?.count, 5);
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
    const app = createApp({ pool, origin: "local", logError: () => undefined, now: () => NOW, holidays: async () => [] });
    const cookie = await signIn(pool, "manager@example.com");
    const as = (r: request.Test) => r.set("Cookie", cookie);
    const list = await as(request(app).get("/api/admin/users"));
    assert.equal(list.status, 200);
    assert.deepEqual(
      list.body.users.map((u: { displayName: string }) => u.displayName),
      ["관리 나"],
    );
    for (const p of [
      as(request(app).patch(`/api/admin/users/${rows[0]!.id}`)).send({ status: "active" }),
      as(request(app).post(`/api/admin/users/${rows[0]!.id}/pin`)).send({ pin: "333333" }),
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

describe("예전 내보내기의 로그인 기록 파일", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  before(async () => {
    db = await createTestDb();
  });
  after(async () => {
    await db.drop();
  });

  it("이번 manifest에 없는 남은 파일은 세지도 읽지도 않는다(깨져 있어도 옮긴다)", async () => {
    const dir = fakeDir();
    const file = path.join(dir, "manifest.json");
    const m = JSON.parse(fs.readFileSync(file, "utf8"));
    delete m.counts.users__logins;
    fs.writeFileSync(file, JSON.stringify(m));
    fs.appendFileSync(path.join(dir, "users__logins.jsonl"), "깨진 줄\n");
    const result = await importLegacy(db.pool, dir, NOW);
    assert.equal(result.counts["not_imported.users__logins"], undefined);
    assert.ok(!result.unknownFiles.includes("users__logins"));
    assert.equal(result.counts.customers, 31);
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
    syncManifest(dir);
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
    syncManifest(dir);
    await assert.rejects(importLegacy(db.pool, dir, NOW));
    for (const t of ["users", "customers", "products", "category_policies"]) {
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

  it("파일이 빠지거나 잘린 내보내기는 넣지도 맞춰 보지도 않는다", async () => {
    const db = await createTestDb(); // 앞 테스트가 채운 DB 말고 빈 DB
    after(() => db.drop());
    const empty = async () => {
      for (const t of ["users", "customers", "products", "provisions"]) {
        assert.equal((await db.pool.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n, 0, t);
      }
    };
    // 상품 파일이 빠짐: 빈 컬렉션으로 받아들이지 않는다.
    const missing = fakeDir();
    fs.rmSync(path.join(missing, "products.jsonl"));
    await assert.rejects(importLegacy(db.pool, missing, NOW), /products.jsonl이 없어요\(manifest에는 8건\)/);
    await assert.rejects(verifyLegacy(db.pool, missing, { sample: 3, now: NOW }), /products.jsonl이 없어요/);
    // 마지막 완전한 줄에서 잘림: 줄 수가 manifest와 다르다.
    const cut = fakeDir();
    const lines = fs.readFileSync(path.join(cut, "customers.jsonl"), "utf8").split("\n").filter(Boolean);
    fs.writeFileSync(path.join(cut, "customers.jsonl"), lines.slice(0, -1).join("\n") + "\n");
    await assert.rejects(importLegacy(db.pool, cut, NOW), /customers.jsonl의 문서가 30줄인데 manifest에는 31건/);
    await assert.rejects(verifyLegacy(db.pool, cut, { sample: 3, now: NOW }), /30줄인데/);
    // 줄 가운데서 잘림: 줄 수가 같아도 줄바꿈으로 끝나지 않는다.
    const mid = fakeDir();
    const text = fs.readFileSync(path.join(mid, "provisions.jsonl"), "utf8");
    fs.writeFileSync(path.join(mid, "provisions.jsonl"), text.slice(0, -10));
    await assert.rejects(importLegacy(db.pool, mid, NOW), /provisions.jsonl의 문서가 20줄인데 manifest에는 20건/);
    // manifest에 건수가 없거나 가져오기가 읽는 파일이 빠짐.
    const noCounts = fakeDir();
    fs.writeFileSync(path.join(noCounts, "manifest.json"), JSON.stringify({ fake: true }));
    await assert.rejects(importLegacy(db.pool, noCounts, NOW), /건수\(counts\)가 없어요/);
    const noName = fakeDir();
    const m = JSON.parse(fs.readFileSync(path.join(noName, "manifest.json"), "utf8"));
    delete m.counts.visits;
    fs.writeFileSync(path.join(noName, "manifest.json"), JSON.stringify(m));
    await assert.rejects(importLegacy(db.pool, noName, NOW), /manifest.json에 visits 건수가 없어요/);
    await empty();
  });
});

describe("시험용 합성 데이터", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let dir: string;
  let result: LegacyImportResult;
  before(async () => {
    db = await createTestDb();
    await db.pool.query("INSERT INTO users(tailscale_login, display_name, role, status, approved_at) VALUES ('manager@example.com', '관리 나', 'manager', 'active', now())");
    dir = path.join(tmp(), "demo");
    writeDemoExport(dir, NOW);
    result = await importLegacy(db.pool, dir, NOW);
  });
  after(async () => {
    await db.drop();
  });

  it("같은 날짜면 같은 데이터가 나오고, 가짜·시험용 표시가 있다", () => {
    assert.deepEqual(demoExport(NOW), demoExport(NOW));
    assert.notDeepEqual(demoExport(NOW, { seed: 1 }), demoExport(NOW));
    assert.equal(isFakeExport(dir), true);
    assert.equal(isDemoExport(dir), true);
    assert.equal(isDemoExport(fakeDir()), false);
  });

  it("실제 정보처럼 쓰일 수 있는 값이 없다", () => {
    const files = demoExport(NOW);
    for (const c of files.customers!) {
      assert.match(String(c.phonePrimary), /^010-0000-\d{4}$/);
      if (c.phoneSecondary !== undefined) assert.match(String(c.phoneSecondary), /^02-000-\d{4}$/);
      assert.match(String(c.address), /^가상로 /);
    }
    for (const u of files.users!) assert.match(String(u.email), /@example\.com$/);
    for (const p of files.products!) {
      assert.ok(isEan13(String(p.barcode)), String(p.barcode));
      assert.ok(String(p.barcode).startsWith("200"));
    }
    assert.equal(demoBarcode(1).length, 13);
  });

  it("제공 기록은 지금보다 앞이고, 한 번에 30점을 넘지 않고, 고객은 한 달에 한 번만 온다", () => {
    const files = demoExport(NOW);
    const seen = new Set<string>();
    for (const p of files.provisions!) {
      assert.ok(new Date((p.timestamp as { __ts: string }).__ts) < NOW);
      assert.ok(Number(p.total) > 0 && Number(p.total) <= 30, String(p.total));
      const month = `${String(p.customerId)}|${(p.timestamp as { __ts: string }).__ts.slice(0, 7)}`;
      assert.equal(seen.has(month), false, month);
      seen.add(month);
    }
    // 이번 달(KST 12월)과 다섯 달 전(7월)까지 있다.
    const months = new Set(files.visits!.map((v) => String(v.dateKey).slice(0, 7)));
    assert.deepEqual([...months].sort(), ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]);
  });

  it("옮겨도 '확인할 것'이 없고, 확인 도구가 모두 맞다고 한다", async () => {
    assert.deepEqual(result.issues, {});
    // 지금 내보내기 도구처럼 로그인 기록 파일이 없어도 옮긴다.
    assert.equal(fs.existsSync(path.join(dir, "users__logins.jsonl")), false);
    assert.equal(result.counts["not_imported.users__logins"], undefined);
    assert.equal(result.counts.customers, 150);
    const checks = await verifyLegacy(db.pool, dir, { sample: 30, now: NOW });
    assert.deepEqual(checks.filter((c) => !c.ok && !c.info).map((c) => c.name), []);
  });

  it("넣은 뒤 책임자가 주요 화면을 열 수 있다", async () => {
    const app = createApp({ pool: db.pool, origin: "local", logError: () => undefined, now: () => NOW, holidays: async () => [] });
    const cookie = await signIn(db.pool, "manager@example.com");
    const get = (p: string) => request(app).get(p).set("Cookie", cookie);
    assert.equal((await get("/api/me")).body.state, "ok");
    const pages = [
      "/api/dashboard",
      "/api/stats/overview",
      "/api/stats/month?month=2026-12",
      "/api/stats/provisions?from=2026-07-01&to=2026-12-17",
      "/api/stats/visits?from=2026-03-01&to=2026-12-17",
      "/api/stats/lifelove?quarter=2026-Q4",
      "/api/customers",
      "/api/products",
      "/api/category-policies",
      "/api/admin/approvals",
    ];
    const bodies: Record<string, unknown> = {};
    for (const p of pages) {
      const r = await get(p);
      assert.equal(r.status, 200, `${p}: ${JSON.stringify(r.body)}`);
      bodies[p] = r.body;
    }
    // 이번 달(12월) 방문자가 있다.
    assert.ok((bodies["/api/stats/month?month=2026-12"] as { total: number }).total > 0);
  });

  it("설치 DB에 넣기 전에 DB 이름을 그대로 입력해야 한다", () => {
    assert.equal(demoConfirmProblem({ dbName: "foodbank_pos", typed: "foodbank_pos" }), null);
    assert.equal(demoConfirmProblem({ dbName: "foodbank_pos", typed: ' "foodbank_pos" ' }), null);
    assert.match(demoConfirmProblem({ dbName: "foodbank_pos", typed: "y" })!, /달라 넣지 않았어요/);
    assert.match(demoConfirmProblem({ dbName: "foodbank_pos", typed: "" })!, /달라 넣지 않았어요/);
    assert.match(demoConfirmProblem({ dbName: "foodbank_pos", typed: null })!, /입력이 없어/);
  });

  it("시험 설치 표시가 있는 설정 파일의 DB에만 넣는다", () => {
    const d = tmp();
    const file = (name: string, text: string) => {
      const f = path.join(d, name);
      fs.writeFileSync(f, text);
      return f;
    };
    assert.equal(testInstallMarked(path.join(d, "없음.env")), false);
    assert.equal(testInstallMarked(file("prod.env", "DATABASE_URL=postgres://pos:x@127.0.0.1:5432/foodbank_pos\n")), false);
    assert.equal(testInstallMarked(file("zero.env", "POS_TEST_INSTALL=0\n")), false);
    assert.equal(testInstallMarked(file("test.env", "DATABASE_URL=postgres://pos:x@127.0.0.1:5432/foodbank_pos\r\nPOS_TEST_INSTALL=1\r\n")), true);
    assert.equal(testInstallMarked(d), "unreadable"); // 폴더라 읽지 못함
    assert.equal(demoInstallProblem({ fromShell: false, marked: true }), null);
    assert.match(demoInstallProblem({ fromShell: false, marked: false })!, /시험 설치가 아니라/);
    assert.match(demoInstallProblem({ fromShell: false, marked: "unreadable" })!, /읽지 못해/);
    assert.match(demoInstallProblem({ fromShell: true, marked: true })!, /DATABASE_URL을 지우고/);
  });
});

describe("영업 중에 옮기는 날", () => {
  it("그날 아침 예전 앱에 적은 제공이 오늘 기록으로 보이고, 이번 달 중복 막기에도 걸린다", async () => {
    const at = (kst: string) => new Date(`${kst}+09:00`);
    const now = at("2026-12-31T11:30:00");
    const db = await createTestDb();
    try {
      await db.pool.query("INSERT INTO users(tailscale_login, display_name, role, status, approved_at) VALUES ('manager@example.com', '관리 나', 'manager', 'active', now())");
      const dir = path.join(tmp(), "export");
      writeDemoExport(dir, NOW);
      const lines = (f: string) => fs.readFileSync(path.join(dir, `${f}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
      const save = (f: string, docs: unknown[]) => fs.writeFileSync(path.join(dir, `${f}.jsonl`), docs.map((d) => JSON.stringify(d)).join("\n") + "\n");
      const provisions = lines("provisions");
      const visits = lines("visits");
      const customers = lines("customers");
      const cameInDec = new Set(visits.filter((v) => String(v.dateKey).startsWith("2026-12")).map((v) => v.customerId));
      const fresh = customers.filter((c) => c.status === "지원" && !cameInDec.has(c._id));
      // 08:40은 UTC로 전날이라, 예전 앱이 고객 문서의 방문 날짜를 하루 앞으로 적던 때다.
      const [early, later, none] = [fresh[0]!, fresh[1]!, fresh[2]!];
      for (const [c, time, mapDay] of [[early, "2026-12-31T08:40:00", "2026-12-30"], [later, "2026-12-31T10:20:00", "2026-12-31"]] as const) {
        const ts = { __ts: at(time).toISOString() };
        provisions.push({ ...provisions.at(-1)!, _id: `아침_${String(c._id)}`, customerId: c._id, customerName: c.name, customerBirth: c.birth, timestamp: ts, quarterKey: "2026-Q4" });
        visits.push({ _id: `2026-12-31_${String(c._id)}`, day: 20261231, dateKey: "2026-12-31", customerId: c._id, customerName: c.name, periodKey: "26-27", createdAt: ts, createdBy: "demoStaff1" });
        const map = (c.visits ?? {}) as Record<string, string[]>;
        c.visits = { ...map, "26-27": [...(map["26-27"] ?? []), mapDay] };
      }
      save("provisions", provisions);
      save("visits", visits);
      save("customers", customers);
      syncManifest(dir, false);
      const r = await importLegacy(db.pool, dir, now);
      assert.deepEqual(Object.keys(r.issues), ["visits.customer_map_utc_day_merged"]);
      const checks = await verifyLegacy(db.pool, dir, { sample: 150, now });
      assert.deepEqual(checks.filter((c) => !c.ok && !c.info).map((c) => c.name), []);

      const cookie = await signIn(db.pool, "manager@example.com");
      const appAt = (d: Date) => createApp({ pool: db.pool, origin: "local", logError: () => undefined, now: () => d, holidays: async () => [] });
      const idOf = async (c: Record<string, unknown>) => (await db.pool.query<{ id: number }>("SELECT id FROM customers WHERE legacy_id = $1", [c._id])).rows[0]!.id;
      const productId = (await db.pool.query<{ id: number }>("SELECT id FROM products WHERE price = 1 ORDER BY id LIMIT 1")).rows[0]!.id;
      const provide = (d: Date, customerId: number) =>
        request(appAt(d)).post("/api/provisions").set("Cookie", cookie).set("X-Requested-With", "pos").send({ customerId, items: [{ productId, quantity: 1 }], requestId: randomUUID() });
      for (const c of [early, later]) {
        const id = await idOf(c);
        const s = await request(appAt(now)).get(`/api/customers/${id}/provision-status`).set("Cookie", cookie);
        assert.equal(s.body.visitedThisMonth, "2026-12-31");
        const again = await provide(now, id);
        assert.deepEqual([again.status, again.body.error], [409, "MONTHLY_LIMIT"]);
      }
      // 옮기는 동안 종이에 적어 둔 고객은 새 앱에서 기록한다. 셋 다 오늘 방문으로 센다.
      const third = await provide(now, await idOf(none));
      assert.equal(third.status, 201, JSON.stringify(third.body));
      const { rows } = await db.pool.query<{ n: number }>("SELECT count(*)::int AS n FROM visits WHERE visit_date = '2026-12-31'");
      assert.equal(rows[0]!.n, 3);
      const day = await request(appAt(now)).get("/api/stats/provisions?from=2026-12-31&to=2026-12-31").set("Cookie", cookie);
      assert.equal(day.status, 200);
      // 달이 바뀐 이튿날에는 다시 받을 수 있다.
      const next = at("2027-01-01T10:00:00");
      assert.equal((await provide(next, await idOf(later))).status, 201);
    } finally {
      await db.drop();
    }
  });
});

describe("pos 명령", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  const serverDir = path.resolve(import.meta.dirname, "..");
  // 연습용 DB(이름이 _practice로 끝남)를 창에서 정한 것처럼 DATABASE_URL로 넘긴다. 설치 폴더는 빈 임시 폴더.
  const run = (env: NodeJS.ProcessEnv, args: string[], input = "") => {
    const r = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", ...args], { cwd: serverDir, encoding: "utf8", env, input });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const baseEnv = (): NodeJS.ProcessEnv => {
    const env: NodeJS.ProcessEnv = { ...process.env, POS_ENV_FILE: path.join(tmp(), "없는.env"), POS_DATA_DIR: tmp() };
    delete env.DATABASE_URL;
    return env;
  };
  const pos = (...args: string[]) => run({ ...baseEnv(), DATABASE_URL: db.url }, args);
  before(async () => {
    db = await createTestDb("_practice");
  });
  after(async () => {
    await db.drop();
  });

  it("가짜 내보내기는 --practice를 붙여야 넣고, 보고서를 먼저 만들 수 있어야 한다", async () => {
    const work = tmp();
    const dir = path.join(work, "fake");
    assert.equal(pos("legacy-fake", dir).code, 0);
    const report = path.join(work, "report.json");

    const refused = pos("import-legacy", dir, "--report", report);
    assert.equal(refused.code, 1);
    assert.match(refused.err, /--practice/);
    assert.equal(fs.existsSync(report), false);

    // 보고서 폴더가 없으면 옮기기 전에 멈춘다.
    const noFolder = pos("import-legacy", dir, "--practice", "--report", path.join(work, "없는폴더", "r.json"));
    assert.equal(noFolder.code, 1);
    assert.match(noFolder.err, /보고서 파일을 만들 수 없어요/);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM customers")).rows[0].n, 0);

    const ok = pos("import-legacy", dir, "--practice", "--report", report);
    assert.equal(ok.code, 0, ok.err);
    assert.match(ok.out, /합계가 30점을 넘음 \(provisions.total_over_limit\): 1/);
    assert.equal(JSON.parse(fs.readFileSync(report, "utf8")).counts.customers, 31);

    const verify = pos("verify-legacy", dir);
    assert.equal(verify.code, 0, verify.out);
    assert.match(verify.out, /모두 맞아요/);

    // 이미 옮긴 DB: 보고서를 만들어 둔 뒤 멈추면 그 빈 보고서는 지운다.
    const again = path.join(work, "again.json");
    const second = pos("import-legacy", dir, "--practice", "--report", again);
    assert.equal(second.code, 1);
    assert.match(second.err, /이미/);
    assert.equal(fs.existsSync(again), false);
  });

  it("--practice는 실제 내보내기에 쓰지 않고, 명령에 맞지 않는 옵션은 받지 않는다", () => {
    const dir = fakeDir();
    syncManifest(dir, false); // 가짜 표시가 없는 내보내기
    assert.equal(pos("import-legacy", dir, "--practice", "--report", path.join(tmp(), "r.json")).code, 2);
    assert.equal(pos("import-legacy", dir, "--sample", "3").code, 2);
    assert.equal(pos("verify-legacy", dir, "--practice").code, 2);
    const missing = pos("import-legacy", path.join(tmp(), "없음"), "--practice");
    assert.equal(missing.code, 1);
    assert.match(missing.err, /폴더가 없어요/);
  });

  it("--practice는 따로 정한 연습용 DB에만 넣고, 실제 서버 DB면 쓰기 전에 거부한다", async () => {
    // 새로 설치해 아직 비어 있는 실제 서버 DB처럼, 이름이 _practice로 끝나지 않는 빈 DB.
    const real = await createTestDb();
    try {
      const dir = fakeDir();
      const report = path.join(tmp(), "r.json");
      const empty = async (pool: Pool) => {
        for (const t of ["users", "customers", "products", "provisions"]) {
          assert.equal((await pool.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n, 0, t);
        }
      };

      const notPractice = run({ ...baseEnv(), DATABASE_URL: real.url }, ["import-legacy", dir, "--practice", "--report", report]);
      assert.equal(notPractice.code, 1);
      assert.match(notPractice.err, /_practice로 끝나야 해요/);
      assert.equal(fs.existsSync(report), false);
      await empty(real.pool);

      // 설정 파일(pos.env, .env)의 DATABASE_URL은 연습 이름이어도 받지 않는다.
      const envFile = path.join(tmp(), "pos.env");
      fs.writeFileSync(envFile, `DATABASE_URL=${db.url}\n`);
      const fromFile = run({ ...baseEnv(), POS_ENV_FILE: envFile }, ["import-legacy", dir, "--practice", "--report", report]);
      assert.equal(fromFile.code, 1);
      assert.match(fromFile.err, /설정 파일의 DB를 쓰지 않아요/);

      // 이 PC의 설치 설정(pos.env)이 같은 DB를 쓰면 받지 않는다.
      const dataDir = tmp();
      fs.writeFileSync(path.join(dataDir, "pos.env"), `DATABASE_URL=${db.url}\n`);
      const installed = run({ ...baseEnv(), POS_DATA_DIR: dataDir, DATABASE_URL: db.url }, ["import-legacy", dir, "--practice", "--report", report]);
      assert.equal(installed.code, 1);
      assert.match(installed.err, /설치 설정\(pos.env\)이 쓰는 DB와 같아요/);
      assert.equal(fs.existsSync(report), false);
    } finally {
      await real.drop();
    }
  });

  it("시험용 합성 데이터는 시험 설치에서만, DB 이름을 입력해야 넣는다", async () => {
    // 막 설치한 빈 DB. 실제 서버도 이전 전에는 이렇게 비어 있고 DB 이름(foodbank_pos)도 같다.
    // 같은 DB를 가리키는 실제 설치 설정과 시험 설치 설정을 따로 두고, 시험 설치 표시만 다르게 한다.
    const inst = await createTestDb();
    try {
      const work = tmp();
      const dir = path.join(work, "demo");
      const made = pos("legacy-fake", dir, "--demo");
      assert.equal(made.code, 0, made.err);
      assert.equal(isDemoExport(dir), true);
      const install = (marker: string) => {
        const dataDir = tmp();
        fs.writeFileSync(path.join(dataDir, "pos.env"), `DATABASE_URL=${inst.url}\n${marker}`);
        return { ...baseEnv(), POS_DATA_DIR: dataDir, POS_ENV_FILE: path.join(dataDir, "pos.env") };
      };
      const prod = install("");
      const test = install("POS_TEST_INSTALL=1\n");
      const dbName = new URL(inst.url).pathname.slice(1);
      const report = path.join(work, "r.json");
      const count = async (table: string) => (await inst.pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n as number;
      const untouched = async () => {
        assert.equal(fs.existsSync(report), false);
        assert.equal(await count("customers"), 0);
        assert.equal(await count("products"), 0);
      };

      // 실제 설치: 맞는 DB 이름을 입력해도, 창에 시험 설치 표시를 정해도 쓰기 전에(보고서도 만들기 전에) 멈춘다.
      const prodRefused = run(prod, ["import-legacy", dir, "--demo", "--report", report], `${dbName}\n`);
      assert.equal(prodRefused.code, 1);
      assert.match(prodRefused.err, /시험 설치가 아니라/);
      assert.doesNotMatch(prodRefused.err, /입력하세요/);
      const shellMarker = run({ ...prod, POS_TEST_INSTALL: "1" }, ["import-legacy", dir, "--demo", "--report", report], `${dbName}\n`);
      assert.equal(shellMarker.code, 1);
      assert.match(shellMarker.err, /시험 설치가 아니라/);
      // 시험 설치 설정이 있어도 창에서 DB를 따로 정하면 그 DB에는 표시가 없는 것으로 본다.
      const fromShell = run({ ...test, DATABASE_URL: inst.url }, ["import-legacy", dir, "--demo", "--report", report], `${dbName}\n`);
      assert.equal(fromShell.code, 1);
      assert.match(fromShell.err, /DATABASE_URL을 지우고/);
      await untouched();

      // 시험 설치: 플래그 조합, 확인 입력.
      const noFlag = run(test, ["import-legacy", dir, "--report", report]);
      assert.equal(noFlag.code, 1);
      assert.match(noFlag.err, /--demo/);
      assert.equal(run(test, ["import-legacy", dir, "--demo", "--practice", "--report", report]).code, 2);
      assert.equal(run(test, ["import-legacy", fakeDir(), "--demo", "--report", report]).code, 2);
      const wrong = run(test, ["import-legacy", dir, "--demo", "--report", report], "yes\n");
      assert.equal(wrong.code, 1);
      assert.match(wrong.err, /달라 넣지 않았어요/);
      const none = run(test, ["import-legacy", dir, "--demo", "--report", report]);
      assert.equal(none.code, 1);
      assert.match(none.err, /입력이 없어/);
      await untouched();

      const ok = run(test, ["import-legacy", dir, "--demo", "--report", report], `${dbName}\n`);
      assert.equal(ok.code, 0, ok.err);
      assert.equal(await count("customers"), 150);
      assert.doesNotMatch(ok.out, /확인할 것/);
      const verify = run(test, ["verify-legacy", dir]);
      assert.equal(verify.code, 0, verify.out);
      assert.equal(pos("legacy-fake", dir, "--demo").code, 1); // 비어 있지 않은 폴더
      assert.equal(pos("legacy-fake").code, 2);
    } finally {
      await inst.drop();
    }
  });

  it("빈 보고서 파일이 남아 있으면 그렇다고 알린다", () => {
    const report = path.join(tmp(), "r.json");
    fs.writeFileSync(report, "");
    const r = pos("import-legacy", fakeDir(), "--practice", "--report", report);
    assert.equal(r.code, 1);
    assert.match(r.err, /빈 파일이에요/);
    assert.match(r.err, /pos verify-legacy/);
    assert.doesNotMatch(r.err, /비어 있어요\)/);
  });
});
