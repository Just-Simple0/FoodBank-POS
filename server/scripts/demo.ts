/**
 * 화면 확인용 데모 서버. 가짜 tailnet과 가짜 데이터만 쓴다(실제 고객·직원 데이터 금지).
 *
 *   TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5432/postgres npm run demo -w server
 *
 * 임시 DB를 만들어 가짜 계정·기기를 넣고, 127.0.0.1:3100에서 web/dist를 함께 내보낸다.
 * http://127.0.0.1:3100/__demo 에서 누구로 접속할지 고른다. 끝내면(Ctrl+C) 임시 DB를 지운다.
 * 배포 빌드(dist)에는 들어가지 않는다.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { createApp } from "../src/app.js";
import { dayKey, kstDate, periodKey, quarterKey } from "../src/kst.js";
import type { WhoIs, WhoIsResult } from "../src/tailscale/whois.js";
import { createTestDb } from "../test/helpers/db.js";

// 실제 메인 PC에서 잘못 켜는 일을 막는다(이 서버는 누구든 관리직으로 들여보낸다).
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

// 가짜 기기. IP는 100.64.0.0/10 안의 예시 값, 계정은 example.com.
const nodes: Record<string, WhoIsResult & { ip: string }> = {};
function node(key: string, login: string, displayName: string, nodeName: string, os: string) {
  const n = Object.keys(nodes).length + 1;
  nodes[key] = { ip: `100.64.10.${n}`, nodeId: `nDEMO${n}CNTRL`, nodeName, os, tags: [], login, displayName };
}
node("kimDesk", "kim.manager@example.com", "김관리", "office-desk-1", "windows");
node("kimLaptop", "kim.manager@example.com", "김관리", "kim-laptop", "macOS");
node("kimOld", "kim.manager@example.com", "김관리", "old-tablet", "android");
node("leeDesk", "lee.staff@example.com", "이사무", "office-desk-2", "windows");
node("leeLost", "lee.staff@example.com", "이사무", "lee-phone", "iOS");
node("park", "park.new@example.com", "박신규", "front-desk", "windows");
node("choi", "choi.paused@example.com", "최중지", "choi-pc", "windows");
node("han1", "han.busy@example.com", "한다기", "han-desk", "windows");
node("han2", "han.busy@example.com", "한다기", "han-laptop", "windows");
node("han3", "han.busy@example.com", "한다기", "han-tablet", "android");
node("han4", "han.busy@example.com", "한다기", "han-new-pc", "windows");
// 이사무의 사무실 PC를 다른 계정으로 쓰려는 경우
node("jungOnLee", "jung.other@example.com", "정다른", "office-desk-2", "windows");
nodes.jungOnLee!.nodeId = nodes.leeDesk!.nodeId;

const personas: Record<string, { label: string; node: string }> = {
  manager: { label: "관리직(김관리)", node: "kimDesk" },
  staff: { label: "사무직(이사무)", node: "leeDesk" },
  pending: { label: "처음 접속, 승인 대기(박신규)", node: "park" },
  disabled: { label: "사용 중지 계정(최중지)", node: "choi" },
  limit: { label: "기기 수 초과(한다기의 4번째 기기)", node: "han4" },
  conflict: { label: "다른 계정에 등록된 기기(정다른)", node: "jungOnLee" },
  blocked: { label: "관리직이 해제한 기기(이사무의 휴대폰)", node: "leeLost" },
};

const whois: WhoIs = {
  async lookup(ip) {
    const n = Object.values(nodes).find((x) => x.ip === ip);
    return n ? { ...n } : null;
  },
};

const db = await createTestDb();
const q = (sql: string, params: unknown[] = []) => db.pool.query(sql, params);

async function user(login: string, name: string, role: string, status: string): Promise<number> {
  const { rows } = await q(
    `INSERT INTO users(tailscale_login, display_name, role, status, approved_at, created_at)
     VALUES ($1, $2, $3, $4, CASE WHEN $4 <> 'pending' THEN now() - interval '40 days' END, now() - interval '60 days') RETURNING id`,
    [login, name, role, status],
  );
  return rows[0].id;
}
async function device(userId: number, key: string, opts: { status?: string; blocked?: boolean; daysAgo?: number; by?: number } = {}) {
  const n = nodes[key]!;
  const days = opts.daysAgo ?? 0;
  await q(
    `INSERT INTO devices(user_id, node_id, node_name, os, status, first_seen, last_seen, revoked_by, revoked_at, blocked)
     VALUES ($1, $2, $3, $4, $5, now() - interval '50 days', now() - make_interval(days => $6), $7,
             CASE WHEN $5 = 'revoked' THEN now() - make_interval(days => $6) END, $8)`,
    [userId, n.nodeId, n.nodeName, n.os, opts.status ?? "active", days, opts.by ?? null, opts.blocked ?? false],
  );
}

const kim = await user("kim.manager@example.com", "김관리", "manager", "active");
const lee = await user("lee.staff@example.com", "이사무", "staff", "active");
const choi = await user("choi.paused@example.com", "최중지", "staff", "disabled");
const han = await user("han.busy@example.com", "한다기", "staff", "active");
await user("jung.other@example.com", "정다른", "staff", "active");
await device(kim, "kimDesk");
await device(kim, "kimLaptop", { daysAgo: 3 });
await device(kim, "kimOld", { status: "revoked", daysAgo: 20, by: kim });
await device(lee, "leeDesk", { daysAgo: 1 });
await device(lee, "leeLost", { status: "revoked", blocked: true, daysAgo: 5, by: kim });
await device(choi, "choi", { daysAgo: 30 });
await device(han, "han1");
await device(han, "han2", { daysAgo: 2 });
await device(han, "han3", { daysAgo: 9 });
await q(`INSERT INTO notifications(kind, detail) VALUES ('device_self_revoked', $1)`, [JSON.stringify({ user_id: lee })]);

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

// 오늘 화면의 요청·알림 카드: 이사무가 이어 보낸 고객 등록, 거부된 요청의 소식, 지난밤 백업.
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
await q("INSERT INTO backup_runs(kind, started_at, finished_at, ok, size) VALUES ('nightly', now() - interval '8 hours', now() - interval '8 hours', true, 48000000)");

const outer = express();
outer.disable("x-powered-by");

// 누구로 접속할지 고르는 쪽. 실제 앱에는 없다.
outer.get("/__demo", (_req, res) => {
  const links = Object.entries(personas)
    .map(([k, p]) => `<li><a href="/__demo/as/${k}">${p.label}</a></li>`)
    .join("");
  res.type("html").send(`<!doctype html><meta charset="utf-8"><title>데모 접속</title><h1>누구로 접속할까요?</h1><ul>${links}</ul>`);
});
outer.get("/__demo/as/:who", (req, res) => {
  const who = req.params.who;
  if (!personas[who]) {
    res.status(404).send("없는 데모 사용자");
    return;
  }
  res.cookie("demo_as", who, { httpOnly: true, sameSite: "strict" }).redirect("/");
});

// 고른 사람의 기기에서 접속한 것처럼, 그 기기의 tailnet 주소를 소켓 주소 대신 넘긴다(실제 앱과 같은 direct 방식).
// 아직 고르지 않았으면 고르는 쪽으로.
const demoPeer = new WeakMap<express.Request, string>();
outer.use((req, res, next) => {
  const who = /(?:^|;\s*)demo_as=([a-z]+)/.exec(req.headers.cookie ?? "")?.[1];
  const persona = who ? personas[who] : undefined;
  if (!persona) {
    if (req.path.startsWith("/api")) res.status(401).json({ error: "DEMO", message: "/__demo에서 접속할 사람을 고르세요." });
    else res.redirect("/__demo");
    return;
  }
  demoPeer.set(req, nodes[persona.node]!.ip);
  next();
});

outer.use(
  createApp({
    pool: db.pool,
    whois,
    remoteAddressOf: (req) => demoPeer.get(req),
    maxDevicesPerUser: 3,
    webDir,
    logError: (err) => console.error(err),
  }),
);

const server = outer.listen(PORT, "127.0.0.1", () => {
  console.log(`데모: http://127.0.0.1:${PORT}/__demo (가짜 데이터, Ctrl+C로 끝내면 임시 DB 삭제)`);
});
const stop = () => {
  // 브라우저가 붙잡고 있는 연결도 끊어야 close가 끝나고 임시 DB가 지워진다.
  server.close(() => {
    void db.drop().then(() => process.exit(0));
  });
  server.closeAllConnections();
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
