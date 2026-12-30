import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import request from "supertest";
import { createApp } from "../src/app.js";
import { extractPhones, hasRrn, NAME_NORM_SQL, normalizeName, parseBirth, parseGender, pickPhones, stripRrn } from "../src/customer-data.js";
import { cleanName, MAX_IMPORT_ROWS, type ImportRow } from "../src/customer-import.js";
import type { Pool } from "../src/db.js";
import { AUDIT_DATA, createTestDb } from "./helpers/db.js";
import { signIn } from "./helpers/fake.js";

// 고객·계정은 모두 가짜다(지어낸 이름, example.com, 100.64.0.0/10, 0100000000x 번호).
let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: Pool;
let app: ReturnType<typeof createApp>;
let staff: { cookie: string; login: string };
let manager: { cookie: string; login: string };

before(async () => {
  db = await createTestDb();
  pool = db.pool;
});
after(async () => {
  await db.drop();
});

beforeEach(async () => {
  await pool.query(
    `TRUNCATE notifications, audit_logs, approvals, devices, login_events, users, provision_exchanges, provision_items, provisions, visits,
              customers, products RESTART IDENTITY CASCADE`,
  );
  // 2026-12-16 10:00 KST
  const clock = new Date("2026-12-16T01:00:00Z");
  app = createApp({ pool, origin: "local", logError: () => undefined, now: () => clock });
  staff = await makeUser("staff@example.com", "staff");
  manager = await makeUser("boss@example.com", "manager");
});

function as(who: { cookie: string }) {
  const agent = request(app);
  const wrap = (r: request.Test) => r.set("Cookie", who.cookie);
  return {
    get: (p: string) => wrap(agent.get(p)),
    post: (p: string, body?: object) => wrap(agent.post(p)).send(body ?? {}),
    patch: (p: string, body?: object) => wrap(agent.patch(p)).send(body ?? {}),
  };
}

async function makeUser(login: string, role: "staff" | "manager") {
  await pool.query("INSERT INTO users(tailscale_login, display_name, role, status, approved_at) VALUES ($1, 'Test', $2, 'active', now())", [login, role]);
  const cookie = await signIn(pool, login);
  const me = await as({ cookie }).get("/api/me");
  assert.equal(me.body.state, "ok");
  return { cookie, login };
}

async function customer(over: Record<string, unknown> = {}) {
  const v = {
    name: "김하늘",
    birth: "1948-03-12",
    status: "지원",
    region1: "가나동",
    address: "",
    phone_primary: "01000000001",
    user_type: "",
    category: "",
    note: "",
    ...over,
  };
  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO customers(name, birth, status, region1, address, phone_primary, user_type, category, note)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [v.name, v.birth, v.status, v.region1, v.address, v.phone_primary, v.user_type, v.category, v.note],
  );
  return rows[0]!.id;
}

async function count(sql: string, params: unknown[] = []): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(sql, params);
  return Number(rows[0]!.n);
}

/** 요약에서 대상 전체를 줄인 값(digest)을 뺀 수만. */
function counts(summary: Record<string, unknown>) {
  const { digest, ...rest } = summary;
  assert.equal(typeof digest, "string");
  return rest;
}

const form = (over: Record<string, unknown> = {}) => ({
  name: "박구름",
  birth: "1950-07-01",
  gender: "여",
  status: "지원",
  region1: "다라동",
  address: "",
  phonePrimary: "010-0000-0002",
  phoneSecondary: "",
  userType: "",
  category: "",
  note: "",
  ...over,
});

const row = (over: Partial<ImportRow> = {}): ImportRow => ({
  row: 2,
  name: "박구름",
  birth: "1950.07.01",
  gender: "여",
  status: "",
  region1: "다라동",
  address: "",
  mobile: "010-0000-0002",
  tel: "",
  phone1: "",
  phone2: "",
  userType: "",
  category: "",
  note: "",
  broken: [],
  ...over,
});

describe("정리 함수", () => {
  it("생년월일은 8자리 숫자만, 있는 날짜만, 오늘까지만", () => {
    const t = "2026-12-16";
    assert.equal(parseBirth("19480312", t), "1948-03-12");
    assert.equal(parseBirth("1948.3.12", t), "1948-03-12");
    assert.equal(parseBirth("1948-03-12", t), "1948-03-12");
    assert.equal(parseBirth("2000.02.29", t), "2000-02-29");
    assert.equal(parseBirth("1900.02.29", t), null);
    assert.equal(parseBirth("480312", t), null);
    assert.equal(parseBirth("1948312", t), null);
    assert.equal(parseBirth("2027-01-01", t), null);
    assert.equal(parseBirth("1948-13-01", t), null);
  });

  it("전화번호: 여러 개, 섞인 구분자, 주민번호 조각은 버린다", () => {
    assert.deepEqual(extractPhones("010-0000-0001 / (02)000-0003, 01000000004"), ["01000000001", "020000003", "01000000004"]);
    assert.deepEqual(extractPhones("050312-3000000"), []);
    assert.deepEqual(extractPhones("없음"), []);
    const p = pickPhones("02-000-0003", "010-0000-0001 010-0000-0005 010-0000-0006");
    assert.deepEqual(p, { primary: "01000000001", secondary: "01000000005", dropped: 2 });
  });

  it("이름 비교: JS와 SQL이 같은 공백류(전각·줄바꿈 없는 공백)를 지운다", async () => {
    const raw = "김\u00a0하\u3000늘-\t A";
    const { rows } = await pool.query<{ n: string }>(`SELECT ${NAME_NORM_SQL.replace("(name)", "($1::text)")} AS n`, [raw]);
    assert.equal(rows[0]!.n, normalizeName(raw));
    assert.equal(normalizeName(raw), "김하늘a");
    // 색인도 같은 식이어야 쓰인다
    const idx = await pool.query<{ def: string }>("SELECT indexdef AS def FROM pg_indexes WHERE indexname = 'customers_name_norm_birth'");
    assert.ok(idx.rows[0]!.def.includes("\\u3000\\ufeff-]"));
  });

  it("주민번호 모양을 알아보고 지운다", () => {
    assert.ok(hasRrn("480312-2000000"));
    assert.ok(hasRrn("메모 4803122000000 끝"));
    assert.ok(hasRrn("480312 - 2000000"));
    assert.ok(!hasRrn("010-0000-0001"));
    assert.ok(!hasRrn("20000000000001"));
    assert.equal(stripRrn("480312-2000000"), "");
    // 엑셀이 숫자로 바꿔 앞의 0을 잃은 2000년대생 번호(12자리)
    assert.equal(stripRrn("메모 103124000000"), "메모");
    assert.ok(!hasRrn("01000000001"));
    // 12자리는 05로 시작하는 안심번호만 남긴다
    assert.ok(!hasRrn("050700000001"));
    assert.ok(hasRrn("010111000000"));
    // 뒤를 가린 번호
    assert.equal(stripRrn("참고 480312-2****** 끝"), "참고  끝");
    assert.ok(!hasRrn("480312-2"));
    // 온전한 번호 뒤에 *·x가 붙어도 지운다
    assert.equal(stripRrn("메모 4803122000000x"), "메모 x");
    assert.equal(stripRrn("메모 480312-2000000*"), "메모 *");
  });

  it("성별과 이름", () => {
    assert.equal(parseGender("여자"), "여");
    assert.equal(parseGender("M"), "남");
    assert.equal(parseGender(""), null);
    assert.equal(parseGender("?"), undefined);
    assert.equal(cleanName(" 7. 김하늘 "), "김하늘");
    assert.equal(cleanName("12-이바다"), "이바다");
    assert.equal(cleanName("\u3000김\u00a0하늘 "), "김 하늘");
  });
});

describe("고객 목록", () => {
  it("담당자는 지원 고객만, 숨기는 칸 없이 본다. 주소는 보고 이용자분류는 보지 않는다", async () => {
    await customer({ name: "김하늘", user_type: "차상위계층", category: "독거어르신", address: "가상로 1" });
    await customer({ name: "김바다", status: "중단", birth: "1950-01-01" });
    const s = await as(staff).get("/api/customers").query({ status: "중단" });
    assert.equal(s.status, 200);
    assert.deepEqual(
      s.body.customers.map((c: { name: string }) => c.name),
      ["김하늘"],
    );
    assert.equal(s.body.customers[0].status, undefined);
    assert.equal(s.body.customers[0].userType, undefined);
    assert.equal(s.body.customers[0].category, undefined);
    assert.equal(s.body.customers[0].address, "가상로 1");
    assert.equal(s.body.total, 1);

    const m = await as(manager).get("/api/customers");
    assert.equal(m.body.total, 2);
    const kim = m.body.customers.find((c: { name: string }) => c.name === "김하늘");
    assert.deepEqual([kim.userType, kim.category, kim.address], ["차상위계층", "독거어르신", "가상로 1"]);
    const stopped = await as(manager).get("/api/customers").query({ status: "중단" });
    assert.deepEqual(
      stopped.body.customers.map((c: { name: string }) => c.name),
      ["김바다"],
    );
  });

  it("낱말마다 모두 맞아야 하고, 숫자는 전화·생년월일에서 찾는다", async () => {
    await customer({ name: "김하늘", region1: "가나동", phone_primary: "01000000011" });
    await customer({ name: "김하나", region1: "다라동", birth: "1955-05-05", phone_primary: "01000000022" });
    await customer({ name: "이하늘", region1: "가나동", birth: "1960-01-01", phone_primary: null, note: "휠체어" });
    const names = async (q: string) =>
      (await as(manager).get("/api/customers").query({ q })).body.customers.map((c: { name: string }) => c.name).sort();
    assert.deepEqual(await names("김 가나"), ["김하늘"]);
    assert.deepEqual(await names("0011"), ["김하늘"]);
    assert.deepEqual(await names("1955"), ["김하나"]);
    assert.deepEqual(await names("휠체어"), ["이하늘"]);
    assert.deepEqual(await names("하늘"), ["김하늘", "이하늘"]);
    // LIKE 특수 문자는 글자 그대로
    assert.deepEqual(await names("%"), []);
  });

  it("50명씩 나누고, 최근 방문일로 정렬한다", async () => {
    for (let i = 0; i < 55; i++) await customer({ name: `가${String(i).padStart(2, "0")}`, birth: "1950-01-01" });
    const p2 = await as(manager).get("/api/customers").query({ page: 2 });
    assert.equal(p2.body.total, 55);
    assert.equal(p2.body.customers.length, 5);
    assert.equal(p2.body.customers[0].name, "가50");
    const past = await as(manager).get("/api/customers").query({ page: 9 });
    assert.equal(past.body.customers.length, 0);
    assert.equal(past.body.total, 55);

    await pool.query("TRUNCATE customers RESTART IDENTITY CASCADE");
    const a = await customer({ name: "가" });
    const b = await customer({ name: "나" });
    await customer({ name: "다" });
    await pool.query("INSERT INTO visits(customer_id, visit_date, period_key) VALUES ($1, '2026-11-02', '26-27'), ($2, '2026-10-01', '26-27')", [a, b]);
    await pool.query(
      "INSERT INTO provisions(customer_id, customer_name, provided_at, total, quarter_key) VALUES ($1, '나', '2026-12-01T00:00:00Z', 0, '2026-Q4')",
      [b],
    );
    const r = await as(manager).get("/api/customers").query({ sort: "lastVisit", dir: "desc" });
    assert.deepEqual(
      r.body.customers.map((c: { name: string; lastVisit: string | null }) => [c.name, c.lastVisit]),
      [
        ["나", "2026-12-01"],
        ["가", "2026-11-02"],
        ["다", null],
      ],
    );
  });

  it("담당자는 지원이 아닌 고객을 한 명 보기로도 볼 수 없다", async () => {
    const id = await customer({ status: "제외" });
    assert.equal((await as(staff).get(`/api/customers/${id}`)).status, 404);
    const m = await as(manager).get(`/api/customers/${id}`);
    assert.equal(m.status, 200);
    assert.equal(m.body.customer.status, "제외");
    assert.ok(m.body.customer.version);
  });
});

describe("고객 추가·수정·삭제", () => {
  it("책임자는 바로 추가하고, 이름·생년월일이 같으면 확인을 받는다", async () => {
    const r = await as(manager).post("/api/customers", { customer: form() });
    assert.equal(r.status, 201);
    const c = (await as(manager).get(`/api/customers/${r.body.customer.id}`)).body.customer;
    assert.equal(c.phonePrimary, "01000000002");
    assert.equal(c.birth, "1950-07-01");

    const dup = await as(manager).post("/api/customers", { customer: form({ name: "박 구름", birth: "19500701" }) });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error, "DUPLICATE");
    assert.deepEqual(dup.body.details.customerIds, [r.body.customer.id]);
    const again = await as(manager).post("/api/customers", { customer: form({ name: "박 구름" }), allowDuplicate: true });
    assert.equal(again.status, 201);
    assert.equal(await count("SELECT count(*) AS n FROM customers"), 2);
    assert.equal(await count("SELECT count(*) AS n FROM audit_logs WHERE type = 'customer_create'"), 2);
  });

  it("생년월일·전화번호가 틀리면 받지 않는다", async () => {
    assert.equal((await as(manager).post("/api/customers", { customer: form({ birth: "1950-02-30" }) })).status, 400);
    assert.equal((await as(manager).post("/api/customers", { customer: form({ phonePrimary: "12345" }) })).status, 400);
    assert.equal((await as(manager).post("/api/customers", { customer: form({ name: " " }) })).status, 400);
  });

  it("담당자의 추가는 승인 요청이 되고, 상태·구분·분류·비고까지 모두 담긴다. 승인하면 들어간다", async () => {
    const r = await as(staff).post("/api/customers", { customer: form({ status: "중단", userType: "차상위계층", category: "독거어르신", note: "오전만" }) });
    assert.equal(r.status, 202);
    assert.equal(await count("SELECT count(*) AS n FROM customers"), 0);
    assert.equal(await count("SELECT count(*) AS n FROM notifications WHERE kind = 'pending_approval' AND resolved_at IS NULL"), 1);

    const mine = await as(staff).get("/api/me/approvals");
    assert.equal(mine.body.approvals[0].status, "pending");
    const asked = mine.body.approvals[0].payload.customer;
    assert.deepEqual([asked.status, asked.userType, asked.category, asked.note], ["중단", "차상위계층", "독거어르신", "오전만"]);

    // 담당자는 승인할 수 없다
    assert.equal((await as(staff).post(`/api/admin/approvals/${r.body.approval.id}/approve`)).status, 403);
    const ok = await as(manager).post(`/api/admin/approvals/${r.body.approval.id}/approve`);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.approval.status, "approved");
    assert.equal(await count("SELECT count(*) AS n FROM customers WHERE status = '중단' AND user_type = '차상위계층' AND category = '독거어르신' AND note = '오전만'"), 1);
    assert.equal(await count("SELECT count(*) AS n FROM notifications WHERE kind = 'pending_approval' AND resolved_at IS NULL"), 0);
    // 두 번 승인하지 않는다
    assert.equal((await as(manager).post(`/api/admin/approvals/${r.body.approval.id}/approve`)).status, 409);
  });

  it("담당자가 상태를 고르지 않으면 지원으로 요청한다", async () => {
    const { status: _, ...rest } = form();
    assert.equal((await as(staff).post("/api/customers", { customer: rest })).status, 202);
    const mine = await as(staff).get("/api/me/approvals");
    assert.equal(mine.body.approvals[0].payload.customer.status, "지원");
  });

  it("담당자의 중복 확인은 지원 고객만 보고, 승인 때 다시 본다", async () => {
    await customer({ name: "박구름", birth: "1950-07-01", status: "중단" });
    const r = await as(staff).post("/api/customers", { customer: form() });
    assert.equal(r.status, 202);
    const dup = await as(manager).post(`/api/admin/approvals/${r.body.approval.id}/approve`);
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error, "DUPLICATE");
    const ok = await as(manager).post(`/api/admin/approvals/${r.body.approval.id}/approve`, { allowDuplicate: true });
    assert.equal(ok.status, 200);
    assert.equal(await count("SELECT count(*) AS n FROM customers"), 2);
  });

  it("담당자가 '그대로 요청'해도 승인 때는 지원이 아닌 고객과 다시 비교한다", async () => {
    await customer({ name: "박구름", birth: "1950-07-01", status: "지원" });
    await customer({ name: "박 구름", birth: "1950-07-01", status: "제외" });
    const r = await as(staff).post("/api/customers", { customer: form(), allowDuplicate: true });
    assert.equal(r.status, 202);
    const dup = await as(manager).post(`/api/admin/approvals/${r.body.approval.id}/approve`);
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error, "DUPLICATE");
    assert.equal(dup.body.details.customerIds.length, 2);
  });

  it("이름의 이상한 공백은 보통 공백으로 저장하고, 주민번호는 받지 않는다", async () => {
    const r = await as(manager).post("/api/customers", { customer: form({ name: "\u3000박\u00a0구름" }) });
    assert.equal(r.status, 201);
    const { rows } = await pool.query<{ name: string }>("SELECT name FROM customers WHERE id = $1", [r.body.customer.id]);
    assert.equal(rows[0]!.name, "박 구름");
    const dup = await as(manager).post("/api/customers", { customer: form({ name: "박구름" }) });
    assert.equal(dup.body.error, "DUPLICATE");
    const rrn = await as(manager).post("/api/customers", { customer: form({ name: "이바다", note: "500701-2000000" }) });
    assert.equal(rrn.status, 400);
  });

  it("고칠 때는 불러온 판(version)이 같아야 하고, 바뀐 칸만 기록한다", async () => {
    const id = await customer();
    const c = (await as(manager).get(`/api/customers/${id}`)).body.customer;
    const edit = { ...form({ name: "김하늘", birth: "1948-03-12", phonePrimary: "01000000001", region1: "새동", gender: null }) };
    const r = await as(manager).patch(`/api/customers/${id}`, { version: c.version, customer: edit });
    assert.equal(r.status, 200);
    const log = await pool.query<{ data: { fields: string[] } }>(`SELECT ${AUDIT_DATA} FROM audit_logs WHERE type = 'customer_update'`);
    assert.deepEqual(log.rows[0]!.data.fields.sort(), ["region1"]);
    // 옛 판으로 다시 고치면 막는다
    const old = await as(manager).patch(`/api/customers/${id}`, { version: c.version, customer: { ...edit, region1: "또동" } });
    assert.equal(old.status, 409);
    assert.equal(old.body.error, "STALE");
    // 바뀐 게 없으면
    const now = (await as(manager).get(`/api/customers/${id}`)).body.customer;
    assert.equal((await as(manager).patch(`/api/customers/${id}`, { version: now.version, customer: edit })).body.error, "NO_CHANGES");
  });

  it("담당자의 수정은 승인 요청(상태·구분도 담긴다). 그사이 다른 칸이 고쳐졌으면 승인 때 막는다", async () => {
    const id = await customer({ user_type: "차상위계층" });
    const c = (await as(staff).get(`/api/customers/${id}`)).body.customer;
    assert.deepEqual([c.status, c.userType, c.category], ["지원", "차상위계층", ""]);
    const edit = form({ name: "김하늘", birth: "1948-03-12", phonePrimary: "01000000009", region1: "가나동", gender: null, status: "사망", userType: "" });
    const r = await as(staff).patch(`/api/customers/${id}`, { version: c.version, customer: edit, fields: ["status", "phonePrimary", "userType"] });
    assert.equal(r.status, 202);
    const a = await pool.query<{ changes: Record<string, unknown> }>("SELECT changes FROM approvals WHERE id = $1", [r.body.approval.id]);
    assert.deepEqual(a.rows[0]!.changes, {
      status: { from: "지원", to: "사망" },
      phonePrimary: { from: "01000000001", to: "01000000009" },
      userType: { from: "차상위계층", to: "" },
    });

    // 책임자가 먼저 고치면 요청은 반영되지 않는다
    const m = (await as(manager).get(`/api/customers/${id}`)).body.customer;
    await as(manager).patch(`/api/customers/${id}`, { version: m.version, customer: { ...form({ ...m, phoneSecondary: "", region1: "새동", note: "메모" }) } });
    const late = await as(manager).post(`/api/admin/approvals/${r.body.approval.id}/approve`);
    assert.equal(late.status, 409);
    assert.equal(late.body.error, "STALE");
    const rej = await as(manager).post(`/api/admin/approvals/${r.body.approval.id}/reject`, { note: "다시 요청" });
    assert.equal(rej.body.approval.status, "rejected");

    // 보낸 사람은 내 정보에서 결과와 거부 사유, 처리한 사람, 대상 고객을 본다
    const mine = (await as(staff).get("/api/me/approvals")).body.approvals.find((x: { id: number }) => x.id === r.body.approval.id);
    assert.equal(mine.status, "rejected");
    assert.equal(mine.note, "다시 요청");
    assert.equal(mine.decidedBy, manager.login);
    assert.equal(mine.decidedByName, "Test");
    assert.deepEqual(mine.target, { name: "김하늘", birth: "1948-03-12" });
    // 남이 보낸 요청은 내 목록에 없다
    assert.equal((await as(manager).get("/api/me/approvals")).body.approvals.length, 0);
  });

  /** 있던 고객의 값을 그대로 두고 몇 칸만 바꾼 저장 요청. */
  async function patchAs(who: { cookie: string }, id: number, over: Record<string, unknown>) {
    const c = (await as(who).get(`/api/customers/${id}`)).body.customer;
    return as(who).patch(`/api/customers/${id}`, { version: c.version, customer: { ...form({ ...c, phoneSecondary: c.phoneSecondary ?? "" }), ...over }, fields: Object.keys(over) });
  }
  const noteOf = async (id: number) => (await pool.query<{ note: string }>("SELECT note FROM customers WHERE id = $1", [id])).rows[0]!.note;
  const noteLogs = async () =>
    (await pool.query<{ actor: string; data: Record<string, unknown> }>(`SELECT actor, ${AUDIT_DATA} FROM audit_logs WHERE type = 'customer_note_changed' ORDER BY id`)).rows;

  it("담당자가 비고만 고치면 바로 저장하고, 이전 값과 새 값을 감사 기록에 남긴다", async () => {
    const id = await customer({ note: "휠체어" });
    const r = await patchAs(staff, id, { note: "오전에만 방문" });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { customer: { id }, noteSaved: true });
    assert.equal(await noteOf(id), "오전에만 방문");
    assert.equal(await count("SELECT count(*) AS n FROM approvals"), 0);
    assert.equal(await count("SELECT count(*) AS n FROM notifications"), 0);
    assert.deepEqual(await noteLogs(), [{ actor: staff.login, data: { customerId: id, from: "휠체어", to: "오전에만 방문" } }]);
    // 책임자는 감사 로그의 고객 묶음에서 본다
    const logs = await as(manager).get("/api/admin/audit-logs").query({ group: "customers" });
    assert.equal(logs.body.logs[0].type, "customer_note_changed");
  });

  it("생년월일이 없는 옛 고객은 비운 채로 비고와 다른 칸을 고칠 수 있다. 있던 생년월일을 비우거나 새 고객을 생년월일 없이 넣지는 못한다", async () => {
    const id = await customer({ birth: null, note: "휠체어" });
    const birthOf = async (n: number) => (await pool.query<{ birth: string | null }>("SELECT birth FROM customers WHERE id = $1", [n])).rows[0]!.birth;
    const send = async (who: typeof staff, n: number, over: Record<string, unknown>) => {
      const c = (await as(who).get(`/api/customers/${n}`)).body.customer;
      return as(who).patch(`/api/customers/${n}`, { version: c.version, customer: { ...form(c), phoneSecondary: "", ...over }, fields: Object.keys(over) });
    };
    const note = await send(staff, id, { note: "오전에만 방문" });
    assert.equal(note.status, 200, JSON.stringify(note.body));
    assert.equal(await noteOf(id), "오전에만 방문");
    // 다른 칸은 승인 요청이고, 승인해도 생년월일은 빈 채로 남는다
    const ask = await send(staff, id, { region1: "새동" });
    assert.equal(ask.status, 202, JSON.stringify(ask.body));
    assert.equal((await as(manager).post(`/api/admin/approvals/${ask.body.approval.id}/approve`)).status, 200);
    assert.equal((await send(manager, id, { address: "가짜로 1" })).status, 200);
    assert.equal(await birthOf(id), null);
    // 고친 칸을 알리지 않는 옛 화면도 같다
    const c = (await as(manager).get(`/api/customers/${id}`)).body.customer;
    assert.equal((await as(manager).patch(`/api/customers/${id}`, { version: c.version, customer: { ...form(c), phoneSecondary: "", birth: "", note: "" } })).status, 200);
    // 적으면 들어가고, 한번 있으면 비우지 못한다
    assert.equal((await send(manager, id, { birth: "가나다" })).status, 400);
    assert.equal((await send(manager, id, { birth: "19480312" })).status, 200);
    for (const birth of [null, "", " "]) {
      const r = await send(manager, id, { birth });
      assert.deepEqual([r.status, r.body.error], [400, "BIRTH_REQUIRED"], JSON.stringify(birth));
    }
    assert.equal(await birthOf(id), "1948-03-12");
    // 새 고객은 한 명도, 여러 명도 꼭 적는다
    for (const birth of [null, ""]) {
      assert.equal((await as(manager).post("/api/customers", { customer: form({ birth }) })).status, 400);
      assert.equal((await as(manager).post("/api/customers/batch", { requestId: randomUUID(), customers: [form({ birth })] })).status, 400);
    }
  });

  it("업데이트 전에 열어 둔 담당자 화면(고친 칸을 알리지 않음)이 빈 값으로 보낸 구분·분류는 지우지 않는다", async () => {
    const id = await customer({ user_type: "차상위계층", category: "독거어르신" });
    const c = (await as(staff).get(`/api/customers/${id}`)).body.customer;
    const old = { ...form({ ...c, phoneSecondary: "" }), region1: "새동", userType: "", category: "" };
    const r = await as(staff).patch(`/api/customers/${id}`, { version: c.version, customer: old });
    assert.equal(r.status, 202);
    const a = await pool.query<{ changes: Record<string, unknown> }>("SELECT changes FROM approvals WHERE id = $1", [r.body.approval.id]);
    assert.deepEqual(a.rows[0]!.changes, { region1: { from: "가나동", to: "새동" } });
  });

  it("고친 칸을 알리면 그 칸만 보고, 대표 전화를 비우면 보조가 올라온다", async () => {
    const id = await customer({ phone_primary: "01000000001", phone_secondary: "01000000002" });
    const c = (await as(manager).get(`/api/customers/${id}`)).body.customer;
    const r = await as(manager).patch(`/api/customers/${id}`, {
      version: c.version,
      customer: { ...form(c), phonePrimary: "", phoneSecondary: "01000000002", region1: "보내지 않은 동" },
      fields: ["phonePrimary"],
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const { rows } = await pool.query("SELECT region1, phone_primary, phone_secondary FROM customers WHERE id = $1", [id]);
    assert.deepEqual(rows[0], { region1: "가나동", phone_primary: "01000000002", phone_secondary: null });
  });

  it("담당자가 비고와 다른 칸을 함께 고치면 비고는 바로, 나머지만 승인 요청. 승인할 때 그사이 바뀐 비고를 되돌리지 않는다", async () => {
    const id = await customer({ note: "휠체어" });
    const r = await patchAs(staff, id, { note: "오전에만 방문", region1: "새동", category: "독거어르신" });
    assert.equal(r.status, 202);
    assert.equal(r.body.noteSaved, true);
    assert.equal(await noteOf(id), "오전에만 방문");
    const a = await pool.query<{ changes: Record<string, unknown> }>("SELECT changes FROM approvals WHERE id = $1", [r.body.approval.id]);
    assert.deepEqual(a.rows[0]!.changes, { region1: { from: "가나동", to: "새동" }, category: { from: "", to: "독거어르신" } });
    const mine = (await as(staff).get("/api/me/approvals")).body.approvals[0];
    assert.ok(!JSON.stringify(mine).includes("오전에만 방문"));
    // 비고를 바로 저장했다는 표시만 요청에 남는다
    assert.equal(mine.payload.noteSaved, true);

    // 기다리는 동안 비고가 또 바뀌어도(담당자·책임자 모두) 요청은 살아 있고, 비고는 마지막 값이 남는다
    assert.equal((await patchAs(staff, id, { note: "오후에만 방문" })).status, 200);
    assert.equal((await patchAs(manager, id, { note: "보호자 연락 먼저" })).status, 200);
    const ok = await as(manager).post(`/api/admin/approvals/${r.body.approval.id}/approve`);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const { rows } = await pool.query("SELECT region1, category, note FROM customers WHERE id = $1", [id]);
    assert.deepEqual(rows[0], { region1: "새동", category: "독거어르신", note: "보호자 연락 먼저" });
  });

  it("담당자의 저장이 막히면(먼저 고침·같은 고객) 비고도 저장하지 않는다", async () => {
    const id = await customer({ note: "휠체어" });
    await customer({ name: "박구름", birth: "1950-07-01" });
    const c = (await as(staff).get(`/api/customers/${id}`)).body.customer;
    const dup = await patchAs(staff, id, { name: "박구름", birth: "1950-07-01", note: "새 비고" });
    assert.equal(dup.body.error, "DUPLICATE");
    assert.equal(await noteOf(id), "휠체어");

    await patchAs(manager, id, { region1: "다른동" });
    const old = await as(staff).patch(`/api/customers/${id}`, { version: c.version, customer: form({ ...c, phoneSecondary: "", note: "새 비고" }) });
    assert.equal(old.status, 409);
    assert.equal(old.body.error, "STALE");
    assert.equal(await noteOf(id), "휠체어");
    assert.equal(await count("SELECT count(*) AS n FROM approvals"), 0);
    assert.equal((await noteLogs()).length, 0);
    // 주민번호 모양은 바로 저장하는 비고에도 받지 않는다
    assert.equal((await patchAs(staff, id, { note: "500701-2000000" })).status, 400);
  });

  it("담당자가 지원이 아닌 상태로 고쳐 달라는 요청을 승인하면 반영된다", async () => {
    const id = await customer();
    const r = await patchAs(staff, id, { status: "사망" });
    assert.equal(r.status, 202);
    assert.equal(r.body.noteSaved, false);
    assert.equal((await as(staff).get("/api/me/approvals")).body.approvals[0].payload.noteSaved, undefined);
    assert.equal((await as(manager).post(`/api/admin/approvals/${r.body.approval.id}/approve`)).status, 200);
    assert.equal(await count("SELECT count(*) AS n FROM customers WHERE status = '사망'"), 1);
    assert.equal((await as(staff).get(`/api/customers/${id}`)).status, 404);
  });

  it("내 요청 목록은 요청 뒤 비지원으로 바뀐 고객의 지금 이름·생년월일을 보내지 않는다(이력과 결과는 남음)", async () => {
    const id = await customer({ name: "이구름", birth: "1950-01-02" });
    const c = (await as(staff).get(`/api/customers/${id}`)).body.customer;
    const upd = await as(staff).patch(`/api/customers/${id}`, {
      version: c.version,
      customer: form({ name: "이구름", birth: "1950-01-02", phonePrimary: "01000000007", region1: "가나동", gender: null, status: "지원", userType: "" }),
    });
    assert.equal(upd.status, 202);
    const del = await as(staff).post(`/api/customers/${id}/delete`, { version: c.version });
    assert.equal(del.status, 202);
    await as(manager).post(`/api/admin/approvals/${upd.body.approval.id}/reject`, { note: "확인 필요" });

    // 책임자가 비지원(중단)으로 바꾸면서 이름도 고친다
    const m = (await as(manager).get(`/api/customers/${id}`)).body.customer;
    const changed = await as(manager).patch(`/api/customers/${id}`, {
      version: m.version,
      customer: form({ ...m, name: "이새이름", birth: "1950-03-04", status: "중단", phoneSecondary: "", note: "" }),
    });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));

    const res = await as(staff).get("/api/me/approvals");
    const mine = res.body.approvals.filter((x: { targetId: number | null }) => x.targetId === id);
    assert.equal(mine.length, 2);
    const rejected = mine.find((x: { id: number }) => x.id === upd.body.approval.id);
    assert.equal(rejected.status, "rejected");
    assert.equal(rejected.note, "확인 필요");
    for (const x of mine) {
      assert.equal(x.target, null);
      assert.equal(x.targetHidden, true);
    }
    // 새 이름·생년월일은 응답 어디에도 없다. 지우기 요청에 남은 요청할 때의 이름은 그대로.
    const raw = JSON.stringify(res.body);
    assert.ok(!raw.includes("이새이름") && !raw.includes("1950-03-04"), raw);
    assert.equal(mine.find((x: { id: number }) => x.id === del.body.approval.id).payload.name, "이구름");

    // 책임자의 승인 화면은 그대로 지금 이름을 본다
    const queue = (await as(manager).get("/api/admin/approvals")).body.approvals.find((x: { id: number }) => x.id === del.body.approval.id);
    assert.deepEqual(queue.target, { name: "이새이름", birth: "1950-03-04" });
    assert.equal(queue.targetHidden, undefined);

    // 다시 지원으로 바뀌면 담당자도 지금 이름을 본다
    const m2 = (await as(manager).get(`/api/customers/${id}`)).body.customer;
    await as(manager).patch(`/api/customers/${id}`, { version: m2.version, customer: form({ ...m2, status: "지원", phoneSecondary: "", note: "" }) });
    const again = (await as(staff).get("/api/me/approvals")).body.approvals.find((x: { id: number }) => x.id === del.body.approval.id);
    assert.deepEqual(again.target, { name: "이새이름", birth: "1950-03-04" });
    assert.equal(again.targetHidden, undefined);
  });

  it("지우기: 책임자는 바로(기록은 남음), 담당자는 승인 요청, 취소할 수 있다", async () => {
    const id = await customer();
    await pool.query("INSERT INTO visits(customer_id, visit_date, period_key) VALUES ($1, '2026-11-02', '26-27')", [id]);
    const v = (await as(staff).get(`/api/customers/${id}`)).body.customer.version;
    const req = await as(staff).post(`/api/customers/${id}/delete`, { version: v });
    assert.equal(req.status, 202);
    assert.equal(await count("SELECT count(*) AS n FROM customers"), 1);
    const cancel = await as(staff).post(`/api/me/approvals/${req.body.approval.id}/cancel`);
    assert.equal(cancel.body.approval.status, "cancelled");
    // 다른 사람은 내 요청을 취소할 수 없다
    const req2 = await as(staff).post(`/api/customers/${id}/delete`, { version: v });
    assert.equal((await as(manager).post(`/api/me/approvals/${req2.body.approval.id}/cancel`)).status, 404);

    const del = await as(manager).post(`/api/customers/${id}/delete`, { version: v });
    assert.equal(del.status, 200);
    assert.equal(await count("SELECT count(*) AS n FROM customers"), 0);
    assert.equal(await count("SELECT count(*) AS n FROM visits WHERE customer_id IS NULL"), 1);
    // 이미 지워진 고객에 대한 요청은 승인해도 반영할 것이 없다
    const gone = await as(manager).post(`/api/admin/approvals/${req2.body.approval.id}/approve`);
    assert.equal(gone.body.error, "TARGET_GONE");
  });
});

describe("엑셀 올리기", () => {
  it("새 고객, 고칠 고객, 그대로, 오류를 나눠 보여 주고, 빈 칸은 지우지 않는다", async () => {
    await customer({ name: "김하늘", birth: "1948-03-12", region1: "가나동", note: "메모", phone_primary: "01000000001" });
    await customer({ name: "이바다", birth: "1951-01-01", region1: "가나동", phone_primary: null });
    const rows = [
      row({ row: 2 }),
      row({ row: 3, name: "김 하늘", birth: "19480312", region1: "새동", note: "", mobile: "" }),
      row({ row: 4, name: "이바다", birth: "1951-01-01", region1: "가나동", mobile: "", gender: "" }),
      row({ row: 5, name: "", birth: "1950-01-01" }),
      row({ row: 6, name: "최별", birth: "1950-02-30" }),
      row({ row: 7, name: "박구름", birth: "1950-07-01" }),
      row({ row: 8, name: "정솔", birth: "1952-02-02", gender: "모름", status: "보류" }),
    ];
    const p = await as(manager).post("/api/customers/import/preview", { rows, mode: "file" });
    assert.equal(p.status, 200);
    assert.deepEqual(counts(p.body.summary), { total: 7, new: 1, update: 1, same: 1, error: 4, stop: 0 });
    const byRow = Object.fromEntries(p.body.rows.map((r: { row: number }) => [r.row, r]));
    assert.equal(byRow[2].action, "new");
    assert.deepEqual(byRow[3].values, { region1: "새동", gender: "여" });
    assert.equal(byRow[4].action, "same");
    assert.match(byRow[7].errors[0], /2행/);
    assert.equal(byRow[8].errors.length, 2);

    const commit = await as(manager).post("/api/customers/import", { rows, mode: "file", expected: p.body.summary });
    assert.equal(commit.status, 200);
    assert.deepEqual(commit.body.result, { created: 1, updated: 1, stopped: 0 });
    const kim = await pool.query("SELECT region1, note, phone_primary FROM customers WHERE name = '김하늘'");
    assert.deepEqual(kim.rows[0], { region1: "새동", note: "메모", phone_primary: "01000000001" });
  });

  it("미리 본 뒤 바뀌면 반영하지 않는다", async () => {
    const rows = [row()];
    const p = await as(manager).post("/api/customers/import/preview", { rows, mode: "file" });
    await customer({ name: "박구름", birth: "1950-07-01" });
    const r = await as(manager).post("/api/customers/import", { rows, mode: "file", expected: p.body.summary });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, "PREVIEW_STALE");
    assert.equal(await count("SELECT count(*) AS n FROM customers"), 1);
  });

  it("모두 지원 + 명단에 없는 지원 고객은 중단. 오류 줄이 있으면 막는다", async () => {
    await customer({ name: "김하늘", birth: "1948-03-12", status: "중단" });
    await customer({ name: "이바다", birth: "1951-01-01" });
    await customer({ name: "최별", birth: "1952-01-01", status: "사망" });
    const rows = [row({ row: 2, name: "김하늘", birth: "1948-03-12" }), row({ row: 3 })];
    const p = await as(manager).post("/api/customers/import/preview", { rows, mode: "all-support-stop-others" });
    assert.deepEqual(counts(p.body.summary), { total: 2, new: 1, update: 1, same: 0, error: 0, stop: 1 });
    assert.deepEqual(
      p.body.stop.map((s: { name: string }) => s.name),
      ["이바다"],
    );
    const r = await as(manager).post("/api/customers/import", { rows, mode: "all-support-stop-others", expected: p.body.summary });
    assert.deepEqual(r.body.result, { created: 1, updated: 1, stopped: 1 });
    const st = await pool.query<{ name: string; status: string }>("SELECT name, status FROM customers ORDER BY id");
    assert.deepEqual(
      st.rows.map((x) => [x.name, x.status]),
      [
        ["김하늘", "지원"],
        ["이바다", "중단"],
        ["최별", "사망"],
        ["박구름", "지원"],
      ],
    );

    const bad = [row({ row: 2, name: "김하늘", birth: "1948-03-12", gender: "?" })];
    const pb = await as(manager).post("/api/customers/import/preview", { rows: bad, mode: "all-support-stop-others" });
    const rb = await as(manager).post("/api/customers/import", { rows: bad, mode: "all-support-stop-others", expected: pb.body.summary });
    assert.equal(rb.body.error, "IMPORT_HAS_ERRORS");
    // 오류가 있어도 이름·생년월일이 맞는 고객은 중단 명단에 들지 않는다
    assert.ok(!pb.body.stop.some((s: { name: string }) => s.name === "김하늘"));
  });

  it("수가 같아도 중단할 고객이 바뀌면 다시 미리 보게 한다", async () => {
    await customer({ name: "이바다", birth: "1951-01-01" });
    const rows = [row()];
    const p = await as(manager).post("/api/customers/import/preview", { rows, mode: "all-support-stop-others" });
    assert.equal(p.body.summary.stop, 1);
    // 그사이 이바다는 다른 자리에서 중단되고, 다른 지원 고객이 생겼다
    await pool.query("UPDATE customers SET status = '중단'");
    await customer({ name: "최별", birth: "1952-01-01" });
    const r = await as(manager).post("/api/customers/import", { rows, mode: "all-support-stop-others", expected: p.body.summary });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, "PREVIEW_STALE");
  });

  it("미리 본 뒤 중단할 고객의 정보만 바뀌어도 다시 미리 보게 한다", async () => {
    const id = await customer({ name: "이바다", birth: "1951-01-01" });
    const rows = [row()];
    const p = await as(manager).post("/api/customers/import/preview", { rows, mode: "all-support-stop-others" });
    assert.deepEqual(p.body.stop, [{ id, name: "이바다", birth: "1951-01-01" }]);
    // 같은 고객, 같은 수지만 다른 자리에서 생년월일을 바로잡았다
    await pool.query("UPDATE customers SET birth = '1951-01-02', updated_at = clock_timestamp() WHERE id = $1", [id]);
    const r = await as(manager).post("/api/customers/import", { rows, mode: "all-support-stop-others", expected: p.body.summary });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, "PREVIEW_STALE");
    assert.equal(await count("SELECT count(*) AS n FROM customers WHERE status = '중단'"), 0);
  });

  it("미리 본 뒤 고칠 고객의 기존 값만 바뀌어도 다시 미리 보게 한다", async () => {
    const id = await customer({ name: "박구름", birth: "1950-07-01", phone_primary: "01000000001" });
    const rows = [row({ mobile: "010-0000-0009" })];
    const p = await as(manager).post("/api/customers/import/preview", { rows, mode: "file" });
    assert.equal(p.body.summary.update, 1);
    // 다른 자리에서 같은 고객의 전화번호를 고쳤다(고칠 내용과 수는 그대로)
    await pool.query("UPDATE customers SET phone_primary = '01000000005', updated_at = clock_timestamp() WHERE id = $1", [id]);
    const r = await as(manager).post("/api/customers/import", { rows, mode: "file", expected: p.body.summary });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, "PREVIEW_STALE");
    const { rows: now } = await pool.query<{ phone_primary: string }>("SELECT phone_primary FROM customers WHERE id = $1", [id]);
    assert.equal(now[0]!.phone_primary, "01000000005");
  });

  it("엑셀 오류 값이 든 줄은 오류로 두고, 그러면 명단에 없는 고객 중단도 막는다", async () => {
    await customer({ name: "이바다", birth: "1951-01-01" });
    const rows = [row(), row({ row: 3, name: "", birth: "", region1: "가나동", broken: ["이름", "생년월일"] })];
    const p = await as(manager).post("/api/customers/import/preview", { rows, mode: "all-support-stop-others" });
    assert.equal(p.body.summary.error, 1);
    assert.match(p.body.rows[1].errors.join(" "), /엑셀 오류 값/);
    const r = await as(manager).post("/api/customers/import", { rows, mode: "all-support-stop-others", expected: p.body.summary });
    assert.equal(r.body.error, "IMPORT_HAS_ERRORS");
    assert.equal(await count("SELECT count(*) AS n FROM customers WHERE status = '중단'"), 0);
  });

  it("지역번호가 따로 적힌 휴대번호를 맞게 읽고, 넣지 않은 숫자는 그 줄에 알린다", async () => {
    const left = (n: string) => [`전화 칸에 적힌 숫자 가운데 넣지 않은 것이 있어요: ${n}.`];
    const M = "01000000001";
    const cases: [text: string, primary: string | null, secondary: string | null, warnings: string[]][] = [
      // 이 번호는 이슈에 적힌, 만든 것이다
      ["053 010-1234-5678", "01012345678", null, left("053")],
      ["053-010-1234-5678", "01012345678", null, left("053")],
      ["02 010-1234-5678", "01012345678", null, left("02")],
      ["010 010-1234-5678", "01012345678", null, left("010")],
      ["053) 010-1234-5678", "01012345678", null, left("053")],
      ["053/010-1234-5678", "01012345678", null, left("053")],
      ["053 01012345678", "01012345678", null, left("053")],
      ["(053)010-0000-0001", M, null, left("053")],
      ["053.010.0000.0001", M, null, left("053")],
      ["053 010 0000 0001", M, null, left("053")],
      ["053 070-0000-0001", "07000000001", null, left("053")],
      // 집 전화와 휴대번호를 함께 적은 것
      ["053-000-0001 010-0000-0001", M, "0530000001", []],
      ["053-000-0001-010-0000-0001", M, "0530000001", []],
      ["02-0000-0001 / 010-0000-0001 (딸)", M, "0200000001", []],
      ["010-0000-0001, 010-0000-0002", M, "01000000002", []],
      // 가운데가 휴대번호처럼 시작하는 집 전화는 나누지 않는다
      ["053-0101-0001", "05301010001", null, []],
      ["010-0101-0001", "01001010001", null, []],
      ["010-0000-0001 1588-0000", M, null, left("1588-0000")],
      ["010-0000-0001 ０２", M, null, left("０２")],
      ["010-0000-0001 010-0000-0002 010-0000-0003", M, "01000000002", ["전화번호는 두 개까지만 넣어요(1개 뺌)."]],
      ["1588-0000", null, null, ["전화번호를 읽지 못해 비워 둬요."]],
      ["없음", null, null, ["전화번호를 읽지 못해 비워 둬요."]],
      ["", null, null, []],
    ];
    const rows = cases.flatMap(([text], i) => [
      row({ row: 3 * i + 2, name: `가상고객${i}가`, mobile: text }),
      row({ row: 3 * i + 3, name: `가상고객${i}나`, mobile: "", tel: text }),
      row({ row: 3 * i + 4, name: `가상고객${i}다`, mobile: "", phone1: text }),
    ]);
    const p = await as(manager).post("/api/customers/import/preview", { rows, mode: "file" });
    assert.equal(p.body.summary.new, rows.length);
    cases.forEach(([text, primary, secondary, warnings], i) => {
      const got = [0, 1, 2].map((k) => p.body.rows[3 * i + k]);
      for (const g of got.slice(0, 2)) assert.deepEqual([g.values.phonePrimary, g.values.phoneSecondary, g.warnings], [primary, secondary, warnings], text);
      // 대표·보조가 나뉜 명단은 칸마다 하나씩만 넣는다(지금처럼). 하나만 적힌 칸은 똑같이 읽는다.
      if (!secondary) assert.deepEqual([got[2].values.phonePrimary, got[2].warnings], [primary, warnings], text);
    });
    const split = await as(manager).post("/api/customers/import/preview", {
      rows: [row({ mobile: "", phone1: "053 010-0000-0001", phone2: "02-010-0000-0002" }), row({ row: 3, name: "새사람", mobile: "", phone1: "053-000-0001 010-0000-0001" })],
      mode: "file",
    });
    assert.deepEqual(
      split.body.rows.map((x: { values: Record<string, unknown>; warnings: string[] }) => [x.values.phonePrimary, x.values.phoneSecondary, x.warnings]),
      [
        [M, "01000000002", left("053, 02")],
        ["0530000001", null, ["전화번호는 대표·보조 칸의 하나씩만 넣어요(1개 뺌)."]],
      ],
    );
  });

  it("대표·보조 칸이 나뉜 명단은 적힌 순서대로 둔다", async () => {
    const rows = [row({ mobile: "", phone1: "031-000-0001", phone2: "010-0000-0004" })];
    const p = await as(manager).post("/api/customers/import/preview", { rows, mode: "file" });
    assert.equal(p.body.rows[0].values.phonePrimary, "0310000001");
    assert.equal(p.body.rows[0].values.phoneSecondary, "01000000004");
  });

  it("대표·보조 칸이 나뉜 명단에서 보조만 적으면 대표는 그대로 둔다", async () => {
    const id = await customer({ name: "박구름", birth: "1950-07-01", phone_primary: "01000000001", phone_secondary: "01000000002" });
    const rows = [row({ mobile: "", phone1: "", phone2: "010-0000-0003" }), row({ row: 3, name: "새사람", birth: "1960-06-06", mobile: "", phone2: "010-0000-0004" })];
    const p = await as(manager).post("/api/customers/import/preview", { rows, mode: "file" });
    assert.equal(p.body.rows[0].values.phonePrimary, undefined);
    assert.equal(p.body.rows[0].values.phoneSecondary, "01000000003");
    // 새 고객은 보조만 있으면 대표로 올린다
    assert.equal(p.body.rows[1].values.phonePrimary, "01000000004");
    assert.equal(p.body.rows[1].values.phoneSecondary, null);
    const r = await as(manager).post("/api/customers/import", { rows, mode: "file", expected: p.body.summary });
    assert.equal(r.status, 200);
    const { rows: now } = await pool.query("SELECT phone_primary, phone_secondary FROM customers WHERE id = $1", [id]);
    assert.deepEqual(now[0], { phone_primary: "01000000001", phone_secondary: "01000000003" });
  });

  it("한 명 고치기와 엑셀 반영이 같은 고객에서 겹쳐도 서로 기다리다 멈추지 않는다", async () => {
    const id = await customer({ name: "박구름", birth: "1950-07-01", phone_primary: "01000000001" });
    const rows = [row({ mobile: "010-0000-0009" })];
    const p = await as(manager).post("/api/customers/import/preview", { rows, mode: "file" });
    // 한 명 고치기와 같은 순서로 다른 연결에서 고객을 잠근다
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      const { lockCustomer, updateCustomer } = await import("../src/customer-store.js");
      await lockCustomer(c, id);
      const importing = as(manager).post("/api/customers/import", { rows, mode: "file", expected: p.body.summary }).then((r) => r);
      await new Promise((res) => setTimeout(res, 300));
      await updateCustomer(c, id, { note: { from: "", to: "다른 자리" } }, "boss@example.com");
      await c.query("COMMIT");
      const r = await importing;
      // 교착 오류(500) 없이, 그사이 고친 것을 알아보고 다시 미리 보게 한다
      assert.equal(r.status, 409);
      assert.equal(r.body.error, "PREVIEW_STALE");
    } finally {
      c.release();
    }
  });

  it("파일에 섞인 주민번호는 저장 전에 지운다(승인 요청에도 남지 않는다)", async () => {
    const rows = [
      row({ row: 2, birth: "500701-2000000", note: "참고 5007012000000" }),
      row({ row: 3, name: "이바다", birth: "1951-01-01", address: "가나로 1 103124000000", note: "번호 103124000000" }),
    ];
    const p = await as(staff).post("/api/customers/import/preview", { rows, mode: "file" });
    assert.equal(p.body.summary.error, 1);
    const r = await as(staff).post("/api/customers/import", { rows, mode: "file", expected: p.body.summary });
    assert.equal(r.status, 202);
    const { rows: saved } = await pool.query<{ payload: unknown }>("SELECT payload FROM approvals");
    const text = JSON.stringify(saved[0]!.payload);
    assert.ok(!text.includes("2000000"), text);
    assert.ok(!text.includes("103124000000"), text);
  });

  it("같은 이름·생년월일이 여럿이면 그 줄은 오류", async () => {
    await customer({ name: "박구름", birth: "1950-07-01" });
    await customer({ name: "박구름", birth: "1950-07-01", region1: "다른동" });
    const p = await as(manager).post("/api/customers/import/preview", { rows: [row()], mode: "file" });
    assert.equal(p.body.rows[0].action, "error");
    assert.match(p.body.rows[0].errors[0], /여럿/);
  });

  it("담당자: 상태·구분·분류 칸도 읽고, 지원이 아닌 고객과 겹치면 오류, 올리기는 승인 요청", async () => {
    await customer({ name: "박구름", birth: "1950-07-01", region1: "다라동", phone_primary: "01000000002", user_type: "" });
    await customer({ name: "최별", birth: "1952-01-01", status: "중단" });
    const rows = [
      row({ status: "사망", gender: "", userType: "차상위계층", region1: "새동" }),
      row({ row: 3, name: "새사람", birth: "1960-06-06", category: "독거어르신" }),
      row({ row: 4, name: "최별", birth: "1952-01-01" }),
    ];
    const p = await as(staff).post("/api/customers/import/preview", { rows, mode: "file" });
    assert.deepEqual(counts(p.body.summary), { total: 3, new: 1, update: 1, same: 0, error: 1, stop: 0 });
    assert.deepEqual(p.body.rows[0].values, { status: "사망", region1: "새동", userType: "차상위계층" });
    assert.deepEqual(p.body.rows[0].before, { status: "지원", region1: "다라동", userType: "" });
    assert.equal(p.body.rows[1].action, "new");
    assert.equal(p.body.rows[1].values.status, "지원");
    assert.match(p.body.rows[2].errors[0], /지원 중이 아닌/);

    const r = await as(staff).post("/api/customers/import", { rows, mode: "file", expected: p.body.summary });
    assert.equal(r.status, 202);
    assert.equal(await count("SELECT count(*) AS n FROM customers"), 2);
    const list = await as(manager).get("/api/admin/approvals");
    assert.equal(list.body.approvals[0].payload.rowCount, 3);
    assert.equal(list.body.approvals[0].payload.rows, undefined);
    const ok = await as(manager).post(`/api/admin/approvals/${r.body.approval.id}/approve`);
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.approval.result, { created: 1, updated: 1, stopped: 0 });
    const st = await pool.query("SELECT name, status, user_type, category, region1 FROM customers ORDER BY id");
    assert.deepEqual(st.rows, [
      { name: "박구름", status: "사망", user_type: "차상위계층", category: "", region1: "새동" },
      { name: "최별", status: "중단", user_type: "", category: "", region1: "가나동" },
      { name: "새사람", status: "지원", user_type: "", category: "독거어르신", region1: "다라동" },
    ]);
  });

  it("상태·구분·분류를 읽지 않던 때 접수한 요청은 그때 본 결과대로 반영한다", async () => {
    const id = await customer({ name: "박구름", birth: "1950-07-01", region1: "다라동", phone_primary: "01000000002" });
    const seen = [row({ region1: "새동" })];
    const p = await as(staff).post("/api/customers/import/preview", { rows: seen, mode: "file" });
    // 예전 서버는 원래 줄을 그대로 저장하고, 그 칸들을 뺀 결과를 붙였다(중단될 고객 목록은 없었다).
    const raw = [{ ...seen[0]!, status: "사망", userType: "차상위계층", category: "독거어르신" }];
    const { rows } = await pool.query<{ id: number }>("INSERT INTO approvals(type, payload, requested_by) VALUES ('customer_bulk_upload', $1, $2) RETURNING id", [
      JSON.stringify({ rows: raw, mode: "file", summary: p.body.summary }),
      staff.login,
    ]);
    const ok = await as(manager).post(`/api/admin/approvals/${rows[0]!.id}/approve`);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const c = await pool.query("SELECT region1, status, user_type, category FROM customers WHERE id = $1", [id]);
    assert.deepEqual(c.rows[0], { region1: "새동", status: "지원", user_type: "", category: "" });
  });

  it("담당자도 '명단에 없는 지원 고객은 중단'을 요청할 수 있고, 방식과 중단될 고객이 요청에 담겨 승인하면 반영된다", async () => {
    await customer({ name: "박구름", birth: "1950-07-01", region1: "다라동", phone_primary: "01000000002" });
    const gone = await customer({ name: "문이슬", birth: "1949-10-21" });
    const rows = [row({ row: 2, status: "중단", gender: "" })];
    const mode = "all-support-stop-others";
    const p = await as(staff).post("/api/customers/import/preview", { rows, mode });
    assert.equal(p.status, 200);
    assert.deepEqual(counts(p.body.summary), { total: 1, new: 0, update: 0, same: 1, error: 0, stop: 1 });
    assert.deepEqual(p.body.stop, [{ id: gone, name: "문이슬", birth: "1949-10-21" }]);
    const r = await as(staff).post("/api/customers/import", { rows, mode, expected: p.body.summary });
    assert.equal(r.status, 202);

    const asked = (await as(manager).get("/api/admin/approvals")).body.approvals[0].payload;
    assert.equal(asked.mode, mode);
    assert.deepEqual(asked.stop, p.body.stop);
    // 담당자의 내 요청에는 중단될 고객의 이름이 없다(수만)
    const mine = (await as(staff).get("/api/me/approvals")).body.approvals[0].payload;
    assert.equal(mine.stop, undefined);
    assert.equal(mine.summary.stop, 1);

    const ok = await as(manager).post(`/api/admin/approvals/${r.body.approval.id}/approve`);
    assert.deepEqual(ok.body.approval.result, { created: 0, updated: 0, stopped: 1 });
    assert.equal(await count("SELECT count(*) AS n FROM customers WHERE id = $1 AND status = '중단'", [gone]), 1);
  });

  it("담당자: 오류 줄이 있으면 중단까지 하는 방식은 요청도 막는다", async () => {
    await customer({ name: "문이슬", birth: "1949-10-21" });
    const rows = [row(), row({ row: 3, name: "이바다", birth: "" })];
    const mode = "all-support-stop-others";
    const p = await as(staff).post("/api/customers/import/preview", { rows, mode });
    const r = await as(staff).post("/api/customers/import", { rows, mode, expected: p.body.summary });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "IMPORT_HAS_ERRORS");
    assert.equal(await count("SELECT count(*) AS n FROM approvals"), 0);
  });

  it("줄 수와 본문 크기 제한", async () => {
    const many = Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => row({ row: i + 2 }));
    assert.equal((await as(manager).post("/api/customers/import/preview", { rows: many, mode: "file" })).status, 400);
    // 5,000줄은 1MB를 넘어도 받는다
    const big = Array.from({ length: MAX_IMPORT_ROWS }, (_, i) => row({ row: i + 2, name: `가${i}`, note: "비고".repeat(50) }));
    const r = await as(manager).post("/api/customers/import/preview", { rows: big, mode: "file" });
    assert.equal(r.status, 200);
    assert.equal(r.body.summary.new, MAX_IMPORT_ROWS);
  });

  it("승인되지 않은 신원은 큰 본문을 읽기 전에 막는다", async () => {
    const big = Array.from({ length: 3000 }, (_, i) => row({ row: i + 2, note: "비고".repeat(100) }));
    const r = await request(app).post("/api/customers/import/preview").send({ rows: big, mode: "file" });
    assert.ok(r.status === 401 || r.status === 403, `status ${r.status}`);
  });
});

describe("내보내기", () => {
  it("담당자는 숨긴 칸 없이, 감사 기록에는 건수만", async () => {
    await customer({ name: "김하늘", user_type: "차상위계층" });
    await customer({ name: "이바다", birth: "1951-01-01", status: "중단" });
    const s = await as(staff).get("/api/customers/export");
    assert.equal(s.body.customers.length, 1);
    assert.equal(s.body.customers[0].userType, undefined);
    const m = await as(manager).get("/api/customers/export");
    assert.equal(m.body.customers.length, 2);
    const log = await pool.query<{ data: object }>(`SELECT ${AUDIT_DATA} FROM audit_logs WHERE type = 'customer_export' ORDER BY id`);
    assert.deepEqual(
      log.rows.map((x) => x.data),
      [{ count: 1 }, { count: 2 }],
    );
  });
});

describe("고객 여러 명 한 번에 추가(#38)", () => {
  const three = () => [form(), form({ name: "한가람", birth: "1952.4.3" }), form({ name: "오하늘", birth: "19600819", note: "오전만" })];

  it("책임자는 바로 넣고 고객마다 감사 기록을 남긴다. 다시 보내도 한 번만 들어가고, 목록 맨 앞에 둘 수 있다", async () => {
    const old = await customer();
    const body = { requestId: randomUUID(), customers: three() };
    const res = await as(manager).post("/api/customers/batch", body);
    assert.equal(res.status, 201);
    assert.equal(res.body.ids.length, 3);
    const { rows } = await pool.query("SELECT name, birth, phone_primary FROM customers WHERE id = ANY($1::bigint[]) ORDER BY id", [res.body.ids]);
    assert.deepEqual(rows.map((c) => [c.name, c.birth]), [["박구름", "1950-07-01"], ["한가람", "1952-04-03"], ["오하늘", "1960-08-19"]]);
    assert.equal(await count("SELECT count(*) AS n FROM audit_logs WHERE type = 'customer_create'"), 3);
    assert.deepEqual((await as(manager).post("/api/customers/batch", body)).body, res.body);
    assert.equal(await count("SELECT count(*) AS n FROM customers"), 4);

    await pool.query("INSERT INTO visits(customer_id, visit_date, period_key) VALUES ($1, '2026-12-01', '26-27')", [old]);
    const list = (q: string) => as(manager).get(`/api/customers?sort=lastVisit&dir=desc${q}`).then((r) => r.body.customers.map((c: { id: number }) => c.id));
    assert.equal((await list(""))[0], old);
    assert.equal((await list(`&first=${res.body.ids.join(",")}`))[3], old);
    // 이름순(박구름, 오하늘, 한가람)도 번호순도 아니고, 적힌 차례 그대로
    const typed = [res.body.ids[2], res.body.ids[0], res.body.ids[1]];
    assert.deepEqual(await list(`&first=${typed.join(",")}`), [...typed, old]);
    assert.equal((await as(manager).get("/api/customers?first=1;2")).status, 400);
  });

  it("담당자는 같은 시각의 승인 요청 N건이 되고, 한 명씩 승인·거부된다. 다시 보내도 늘지 않는다", async () => {
    const body = { requestId: randomUUID(), customers: three() };
    const res = await as(staff).post("/api/customers/batch", body);
    assert.equal(res.status, 202);
    assert.equal(res.body.approvals.length, 3);
    assert.deepEqual((await as(staff).post("/api/customers/batch", body)).body, res.body);
    assert.equal(await count("SELECT count(*) AS n FROM customers"), 0);
    assert.equal(await count("SELECT count(*) AS n FROM approvals WHERE status = 'pending' AND type = 'customer_add'"), 3);
    assert.equal(await count("SELECT count(DISTINCT requested_at) AS n FROM approvals"), 1);
    assert.equal(await count("SELECT count(*) AS n FROM notifications WHERE kind = 'pending_approval'"), 3);
    assert.equal(await count("SELECT count(*) AS n FROM audit_logs WHERE type = 'approval_requested'"), 3);
    // 관리의 「함께 보낸 등록」과 담당자의 오늘 카드 한 줄
    const list = await as(manager).get("/api/admin/approvals");
    assert.deepEqual(list.body.approvals[0].batch.map((b: { name: string }) => b.name), ["박구름", "한가람", "오하늘"]);
    const today = await as(staff).get("/api/dashboard");
    assert.equal(today.status, 200);
    assert.deepEqual([today.body.requests.count, today.body.requests.oldest.length, today.body.requests.oldest[0].more], [3, 1, 2]);

    const [a, b] = res.body.approvals;
    assert.equal((await as(manager).post(`/api/admin/approvals/${a}/approve`)).status, 200);
    assert.equal((await as(manager).post(`/api/admin/approvals/${b}/reject`)).status, 200);
    assert.equal(await count("SELECT count(*) AS n FROM customers"), 1);
    assert.equal(await count("SELECT count(*) AS n FROM approvals WHERE status = 'pending'"), 1);
  });

  it("한 줄이라도 틀리면 하나도 저장하지 않고 줄 번호와 칸을 알려 준다", async () => {
    for (const who of [manager, staff]) {
      const res = await as(who).post("/api/customers/batch", { requestId: randomUUID(), customers: [form(), form({ name: "", birth: "1955-13-02" }), form({ note: "800101-1234567" })] });
      assert.equal(res.status, 400);
      assert.equal(res.body.error, "BATCH_BLOCKED");
      assert.deepEqual(res.body.details.rows, [{ row: 2, code: "BAD_INPUT", fields: ["name", "birth"] }, { row: 3, code: "BAD_INPUT", fields: ["note"] }]);
    }
    assert.equal(await count("SELECT count(*) AS n FROM customers"), 0);
    assert.equal(await count("SELECT count(*) AS n FROM approvals"), 0);
    const many = Array.from({ length: 51 }, (_, i) => form({ name: `고객${i}` }));
    assert.equal((await as(manager).post("/api/customers/batch", { requestId: randomUUID(), customers: many })).status, 400);
  });

  it("점검에서 보지 못한 같은 고객이 있으면 저장하지 않고 다시 보게 하고, 보고 나면 그대로 넣는다", async () => {
    const id = await customer({ name: "박구름", birth: "1950-07-01" });
    const stopped = await customer({ name: "한 가람", birth: "1952-04-03", status: "중단" });
    const send = (who: { cookie: string }, seen?: number[][]) => as(who).post("/api/customers/batch", { requestId: randomUUID(), customers: three(), ...(seen ? { seen } : {}) });
    const res = await send(manager);
    assert.equal(res.status, 409);
    assert.deepEqual(res.body.details.rows, [{ row: 1, code: "DUPLICATE", customerIds: [id] }, { row: 2, code: "DUPLICATE", customerIds: [stopped] }]);
    // 담당자는 볼 수 있는(지원) 고객만 견준다
    assert.deepEqual((await send(staff)).body.details.rows, [{ row: 1, code: "DUPLICATE", customerIds: [id] }]);
    assert.equal(await count("SELECT count(*) AS n FROM customers"), 2);
    assert.equal((await send(manager, [[id], [stopped]])).status, 201);
    assert.equal(await count("SELECT count(*) AS n FROM customers"), 5);
    assert.equal(await count("SELECT count(*) AS n FROM audit_logs WHERE type = 'customer_create' AND data->>'duplicate' = 'true'"), 2);
  });

  it("같은 고객이 열 명이 넘어도, 점검 뒤에 생긴 한 명을 놓치지 않는다", async () => {
    const one = { name: "박구름", birth: "1950-07-01" };
    for (let i = 0; i < 10; i++) await customer(one);
    const check = async () => (await as(manager).post("/api/customers/batch/check", { customers: [one] })).body.rows[0].same.map((x: { id: number }) => x.id) as number[];
    const send = (seen: number[]) => as(manager).post("/api/customers/batch", { requestId: randomUUID(), customers: [three()[0]!], seen: [seen] });
    const seen = await check();
    await customer(one);
    assert.equal((await send(seen)).status, 409);
    const again = await check();
    assert.equal(again.length, 11);
    assert.equal((await send(again)).status, 201);
  });

  it("점검은 줄마다 같은 고객의 행정구역·최근 방문을 알려 준다. 담당자에게는 지원 고객만", async () => {
    const id = await customer({ name: "박구름", birth: "1950-07-01", region1: "가나동" });
    await customer({ name: "한가람", birth: "1952-04-03", status: "중단" });
    await pool.query("INSERT INTO visits(customer_id, visit_date, period_key) VALUES ($1, '2026-12-01', '26-27')", [id]);
    const customers = [{ name: "박 구름", birth: "1950.7.1" }, { name: "한가람", birth: "19520403" }, { name: "", birth: "1955-13-02" }];
    const boss = await as(manager).post("/api/customers/batch/check", { customers });
    assert.deepEqual(boss.body.rows.map((r: { same: unknown[] }) => r.same.length), [1, 1, 0]);
    assert.deepEqual(boss.body.rows[0].same, [{ id, region1: "가나동", lastVisit: "2026-12-01" }]);
    const mine = await as(staff).post("/api/customers/batch/check", { customers });
    assert.deepEqual(mine.body.rows.map((r: { same: unknown[] }) => r.same.length), [1, 0, 0]);
  });

  it("같은 분이 엇갈려 든 두 묶음과 한 명 추가가 동시에 와도 서로 기다리다 멈추지 않는다", async () => {
    const [x, y, z] = three();
    const send = (customers: object[]) => as(manager).post("/api/customers/batch", { requestId: randomUUID(), customers });
    for (let i = 0; i < 5; i++) {
      await pool.query("DELETE FROM customers");
      const out = await Promise.all([send([x!, y!, z!]), send([z!, y!, x!]), as(manager).post("/api/customers", { customer: y! })]);
      assert.ok(out.every((r) => [201, 409].includes(r.status)), JSON.stringify(out.map((r) => r.status)));
      assert.ok(out.filter((r) => r.status === 201).length >= 1);
    }
  });
});
