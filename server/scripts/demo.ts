/**
 * 화면 확인용 데모 서버. 가짜 데이터만 쓴다(실제 고객·직원 데이터 금지).
 *
 *   TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5432/postgres npm run demo -w server
 *
 * 임시 DB를 만들어 가짜 직원·PC를 넣고, 127.0.0.1에 두 포트를 연다. 끝내면(Ctrl+C) 임시 DB를 지운다.
 * - http://127.0.0.1:3100  메인 PC. /__demo 에서 누구로 들어갈지 고르면 PIN 없이 바로 들어간다.
 * - http://localhost:3101  다른 PC. 메인 PC의 관리 화면에서 만든 등록 링크나 번호로 등록해 본다(꼭 localhost로 연다).
 * 배포 빌드(dist)에는 들어가지 않는다.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { AccessHub } from "../src/access-hub.js";
import { createApp } from "../src/app.js";
import { dayKey, KST_OFFSET_MS, kstDate, periodKey, quarterKey } from "../src/kst.js";
import { hashPin } from "../src/pin.js";
import { createTestDb } from "../test/helpers/db.js";
import { signIn } from "../test/helpers/fake.js";

// 실제 메인 PC에서 잘못 켜는 일을 막는다(이 서버는 누구든 책임자로 들여보낸다).
// 메인 PC는 보통 설정 파일(POS_ENV_FILE이나 .env)로 DB를 정하므로 그것도 본다.
if (
  process.env.NODE_ENV === "production" ||
  process.env.DATABASE_URL ||
  process.env.POS_ENV_FILE ||
  fs.existsSync(path.resolve(".env"))
) {
  console.error("데모는 개발 PC에서만 켜세요(운영 설정이나 .env 파일이 있어요).");
  process.exit(1);
}

const PORT = Number(process.env.DEMO_PORT ?? 3100);
const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "web", "dist");

const personas: Record<string, { label: string; login: string }> = {
  manager: { label: "책임자(김관리)", login: "kim.manager@example.com" },
  staff: { label: "담당자(이사무)", login: "lee.staff@example.com" },
};
/** 데모 직원들의 PIN. */
const DEMO_PIN = "482913";

const db = await createTestDb();
const q = (sql: string, params: unknown[] = []) => db.pool.query(sql, params);

const pinHash = await hashPin(DEMO_PIN);
async function user(login: string, name: string, role: string, status = "active"): Promise<number> {
  const { rows } = await q(
    `INSERT INTO users(tailscale_login, display_name, role, status, pin_hash, approved_at, created_at)
     VALUES ($1, $2, $3, $4, $5, now() - interval '40 days', now() - interval '60 days') RETURNING id`,
    [login, name, role, status, pinHash],
  );
  return rows[0].id;
}
/** 이미 등록된 PC. 키는 지어낸 것이라 실제로 들어올 수는 없고 목록에만 보인다. */
async function device(name: string, opts: { managers?: number[]; suspended?: boolean; daysAgo?: number; browser?: string; os?: string } = {}) {
  const { rows } = await q(
    `INSERT INTO devices(kind, name, status, registered_by, registered_at, last_used_at, stopped_by, stopped_at, public_key, key_id, browser, os)
     VALUES ($1, $2, $3, $4, now() - interval '50 days', now() - make_interval(days => $5), $6, CASE WHEN $6::bigint IS NOT NULL THEN now() - make_interval(days => $5) END,
             'demo', $7, $8, $9) RETURNING id`,
    [opts.managers ? "managers" : "shared", name, opts.suspended ? "suspended" : "active", kim, opts.daysAgo ?? 0, opts.suspended ? kim : null, `demo-${name}`, opts.browser ?? "크롬", opts.os ?? "Windows"],
  );
  await q("INSERT INTO device_managers(device_id, user_id) SELECT $1, unnest($2::bigint[])", [rows[0].id, opts.managers ?? []]);
}

const kim = await user("kim.manager@example.com", "김관리", "manager");
const lee = await user("lee.staff@example.com", "이사무", "staff");
await user("choi.paused@example.com", "최중지", "staff", "disabled");
await user("han.busy@example.com", "한다기", "staff");
const jung = await user("jung.other@example.com", "정다른", "manager");
const nam = await user("nam.temp@example.com", "남임시", "staff");
const oh = await user("oh.locked@example.com", "오잠김", "staff");
await q("UPDATE users SET pin_must_change = true WHERE id = $1", [nam]);
await device("창구 1번 PC", { browser: "엣지" });
await q("INSERT INTO pin_tries(user_id, device_id, failed, locked_at) SELECT $1, id, 5, now() - interval '2 hours' FROM devices WHERE name = '창구 1번 PC'", [oh]);
await device("창구 2번 PC", { daysAgo: 1 });
await device("상담실 PC", { daysAgo: 20, suspended: true });
await device("김관리 노트북", { daysAgo: 3, managers: [kim], os: "Mac 또는 iPad", browser: "사파리" });
await device("책임자 책상 PC", { managers: [kim, jung] });

// 물품 제공 화면용 가짜 상품·고객. 바코드는 매장 내부용 앞자리(200)로 만든 가짜 EAN-13.
function fakeEan(n: number): string {
  const body = `200${String(n).padStart(9, "0")}`;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(body[i]) * (i % 2 === 0 ? 1 : 3);
  return body + String((10 - (sum % 10)) % 10);
}
const demoProducts: [string, string, number][] = [
  ["쌀 4kg", "곡류", 7],
  ["잡곡 1kg", "곡류", 3],
  ["봉지라면 5개입", "라면", 2],
  ["컵라면", "라면", 1],
  ["두유 1L", "음료", 1.5],
  ["보리차 2L", "음료", 1],
  ["참치캔", "통조림", 2],
  ["햄 통조림", "통조림", 2.5],
  ["즉석밥", "즉석식품", 1],
  ["즉석국", "즉석식품", 1],
  ["식용유 900mL", "양념", 3],
  ["간장 500mL", "양념", 2],
  ["휴지 12롤", "생활용품", 4],
  ["세탁세제", "생활용품", 3.5],
  ["비스킷", "과자", 0.5],
  ["초코바", "과자", 0.5],
];
const productIds: number[] = [];
for (const [i, [name, category, price]] of demoProducts.entries()) {
  const { rows } = await q("INSERT INTO products(name, category, price, barcode) VALUES ($1, $2, $3, $4) RETURNING id", [
    name,
    category,
    price,
    fakeEan(i + 1),
  ]);
  productIds.push(rows[0].id);
}
await q(`INSERT INTO category_policies(category, mode, limit_qty, active) VALUES
  ('라면', 'category', 2, true), ('과자', 'price', 3, true), ('생활용품', 'category', 1, true), ('음료', 'category', 1, false)`);

const demoCustomers: [string, string, string][] = [
  ["김하늘", "1948-03-12", "01000000001"],
  ["김하늘", "1961-11-30", "01000000002"],
  ["이바다", "1955-07-08", "01000000003"],
  ["박들판", "1972-01-19", "01000000004"],
  ["최노을", "1944-09-02", "01000000005"],
  ["정새벽", "1983-05-25", "01000000006"],
];
const customerIds: number[] = [];
for (const [name, birth, phone] of demoCustomers) {
  const { rows } = await q("INSERT INTO customers(name, birth, gender, status, region1, phone_primary) VALUES ($1, $2, '여', '지원', '가나동', $3) RETURNING id", [
    name,
    birth,
    phone,
  ]);
  customerIds.push(rows[0].id);
}
await q("INSERT INTO customers(name, birth, status, region1) VALUES ('한구름', '1950-02-02', '중단', '가나동')");
// 박들판: 이번 달에 이미 받음. 최노을: 이번 분기에 생명사랑을 받음(지난달, 교환 가능).
async function pastProvision(customerIdx: number, daysAgo: number, lifelove: boolean, lines: [number, number][]) {
  const at = new Date(Date.now() - daysAgo * 24 * 3600 * 1000);
  const kd = kstDate(at);
  const cid = customerIds[customerIdx]!;
  const [name, birth] = demoCustomers[customerIdx]!;
  const total = lines.reduce((s, [pi, qty]) => s + demoProducts[pi]![2] * qty, 0);
  const { rows } = await q(
    `INSERT INTO provisions(customer_id, customer_name, customer_birth, total, provided_at, handled_by, lifelove, quarter_key)
     VALUES ($1, $2, $3, $4, $5, 'lee.staff@example.com', $6, $7) RETURNING id`,
    [cid, name, birth, total, at, lifelove, quarterKey(kd)],
  );
  for (const [pi, qty] of lines) {
    const [pname, cat, price] = demoProducts[pi]!;
    await q("INSERT INTO provision_items(provision_id, product_id, name, category, price, quantity) VALUES ($1, $2, $3, $4, $5, $6)", [
      rows[0].id,
      productIds[pi],
      pname,
      cat,
      price,
      qty,
    ]);
  }
  await q("INSERT INTO visits(customer_id, visit_date, period_key, created_at, source) VALUES ($1, $2, $3, $4, 'app')", [
    cid,
    dayKey(kd),
    periodKey(kd),
    at,
  ]);
}
await pastProvision(3, 0, false, [
  [0, 1],
  [4, 2],
]);
const today = kstDate(new Date());
const lastMonthSameQuarter = today.month % 3 !== 1;
// 분기의 첫 달이면 지난달이 다른 분기라 오늘 받은 것으로 둔다(그때는 월 제한도 함께 보인다).
await pastProvision(4, lastMonthSameQuarter ? today.day : 0, true, [
  [0, 1],
  [6, 2],
  [14, 3],
]);

// 오늘 화면의 요청·알림 카드: 이사무가 이어 보낸 고객 등록, 거부된 요청의 소식, 마지막 자동 백업.
const demoRequest = async (type: string, payload: object, minutesAgo: number) => {
  const { rows } = await q(
    "INSERT INTO approvals(type, payload, requested_by, requested_at) VALUES ($1, $2, 'lee.staff@example.com', now() - make_interval(mins => $3)) RETURNING id",
    [type, JSON.stringify(payload), minutesAgo],
  );
  return rows[0].id as number;
};
for (const [i, name] of ["문가을", "정하린", "백시온"].entries()) {
  const id = await demoRequest("customer_add", { customer: { name, birth: "1951-02-03", status: "지원" }, allowDuplicate: false }, 90 - i);
  await q("INSERT INTO notifications(kind, detail) VALUES ('pending_approval', $1)", [JSON.stringify({ approvalId: id, type: "customer_add" })]);
}
const rejected = await demoRequest("customer_add", { customer: { name: "한여름", birth: "1960-05-06", status: "지원" }, allowDuplicate: false }, 60 * 24);
await q("UPDATE approvals SET status = 'rejected', decided_by = 'kim.manager@example.com', decided_at = now(), decision_note = '생년월일을 확인해 주세요.' WHERE id = $1", [rejected]);
await q("INSERT INTO notifications(kind, user_id, detail) VALUES ('request_rejected', $1, $2)", [lee, JSON.stringify({ approvalId: rejected, type: "customer_add", hasNote: true })]);
const backedUp = new Date(Date.now() - 8 * 3_600_000);
await q("INSERT INTO backup_runs(kind, started_at, finished_at, ok, size) VALUES ('nightly', $1, $1, true, 48000000)", [backedUp]);
const autoBackupAt = (Math.floor(backedUp.getTime() / 60_000) + KST_OFFSET_MS / 60_000) % 1440;

const PUBLIC_PORT = PORT + 1;
const hub = new AccessHub(db.pool, { publicOrigin: `http://localhost:${PUBLIC_PORT}`, log: (m) => console.log(m) });
const shared = { pool: db.pool, hub, webDir, autoBackupAt, logError: (err: unknown) => console.error(err) };

const outer = express();
outer.disable("x-powered-by");

// 누구로 들어갈지 고르는 쪽. 실제 앱에는 없다.
outer.get("/__demo", (_req, res) => {
  const links = Object.entries(personas)
    .map(([k, p]) => `<li><a href="/__demo/as/${k}">${p.label}</a></li>`)
    .join("");
  res.type("html").send(`<!doctype html><meta charset="utf-8"><title>데모 접속</title><h1>누구로 들어갈까요?</h1><ul>${links}<li><a href="/__demo/as/none">직원 고르기부터(PIN ${DEMO_PIN})</a></li></ul>`);
});
outer.get("/__demo/as/:who", async (req, res) => {
  const p = personas[req.params.who];
  // none: 끝난 세션처럼 아무 값이나 넣어 직원 고르기로.
  const cookie = p ? await signIn(db.pool, p.login) : "pos_pin_local=none";
  res.append("Set-Cookie", `${cookie}; Path=/; HttpOnly; SameSite=Strict`).redirect("/");
});
outer.use(createApp({ ...shared, origin: "local" }));

const server = outer.listen(PORT, "127.0.0.1", () => {
  console.log(`데모(메인 PC): http://127.0.0.1:${PORT}/__demo (가짜 데이터, Ctrl+C로 끝내면 임시 DB 삭제)`);
});
const other = createApp({ ...shared, origin: "public" }).listen(PUBLIC_PORT, "127.0.0.1", () => {
  console.log(`데모(다른 PC): http://localhost:${PUBLIC_PORT}/`);
});
const stop = () => {
  // 브라우저가 붙잡고 있는 연결도 끊어야 close가 끝나고 임시 DB가 지워진다.
  server.close(() => {
    void db.drop().then(() => process.exit(0));
  });
  other.close();
  server.closeAllConnections();
  other.closeAllConnections();
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
