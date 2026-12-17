import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
import { practiceProblem } from "../src/legacy/practice.js";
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
    assert.equal(c.login_events, 4);
    assert.equal(c.approvals, 2);
    assert.deepEqual(result.unknownFiles, ["newCollection"]);
    assert.equal(result.issues["provisions.no_time_skipped"]?.count, 1);
    assert.deepEqual(result.issues["products.bad_price_skipped"]?.samples, ["products:4", "products:6", "products:8"]);
    // 보고서의 확인할 것은 모두 설명이 있고, 안내서 표에도 있다.
    const guide = fs.readFileSync(new URL("../../docs/migration.md", import.meta.url), "utf8");
    for (const k of Object.keys(result.issues)) assert.ok(ISSUE_TEXT[k], `설명 없음: ${k}`);
    for (const k of Object.keys(ISSUE_TEXT)) assert.ok(guide.includes(`| \`${k}\` |`), `안내서에 없음: ${k}`);
  });

  it("같은 uid 계정은 하나만, 로그인 기록은 계정 문서 이름으로 잇는다", async () => {
    assert.deepEqual(result.issues["users.same_uid_skipped"]?.samples, ["users:5"]);
    const { rows } = await pool.query<{ legacy_uid: string; display_name: string; logins: number }>(
      `SELECT u.legacy_uid, u.display_name, (SELECT count(*)::int FROM login_events l WHERE l.user_id = u.id) AS logins
         FROM users u WHERE legacy_uid IS NOT NULL ORDER BY legacy_uid`,
    );
    assert.deepEqual(rows, [
      { legacy_uid: "uidBoss", display_name: "관리 나", logins: 1 },
      { legacy_uid: "uidMgr", display_name: "관리 라", logins: 1 },
      { legacy_uid: "uidNew", display_name: "신규 다", logins: 0 },
      { legacy_uid: "uidStaff", display_name: "직원 가", logins: 1 },
    ]);
    assert.deepEqual(result.issues["login_events.no_user"]?.samples, ["users__logins:5"]);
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

describe("pos 명령", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  const serverDir = path.resolve(import.meta.dirname, "..");
  // 연습용 DB(이름이 _practice로 끝남)를 창에서 정한 것처럼 DATABASE_URL로 넘긴다. 설치 폴더는 빈 임시 폴더.
  const run = (env: NodeJS.ProcessEnv, args: string[]) => {
    const r = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", ...args], { cwd: serverDir, encoding: "utf8", env });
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
