/**
 * 화면 확인용 데모 서버. 가짜 tailnet과 가짜 데이터만 쓴다(실제 고객·직원 데이터 금지).
 *
 *   TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5432/postgres npm run demo -w server
 *
 * 임시 DB를 만들어 가짜 계정·기기를 넣고, 127.0.0.1:3100에서 web/dist를 함께 내보낸다.
 * http://127.0.0.1:3100/__demo 에서 누구로 접속할지 고른다. 끝내면(Ctrl+C) 임시 DB를 지운다.
 * 배포 빌드(dist)에는 들어가지 않는다.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { createApp } from "../src/app.js";
import type { WhoIs, WhoIsResult } from "../src/tailscale/whois.js";
import { createTestDb } from "../test/helpers/db.js";

// 실제 서버 PC에서 잘못 켜는 일을 막는다(이 서버는 누구든 관리직으로 들여보낸다).
if (process.env.NODE_ENV === "production" || process.env.DATABASE_URL) {
  console.error("데모는 개발 PC에서만 켜세요(NODE_ENV=production이거나 DATABASE_URL이 정해져 있어요).");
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

// tailscale serve가 붙여 주는 헤더를 흉내 낸다. 아직 고르지 않았으면 고르는 쪽으로.
outer.use((req, res, next) => {
  const who = /(?:^|;\s*)demo_as=([a-z]+)/.exec(req.headers.cookie ?? "")?.[1];
  const persona = who ? personas[who] : undefined;
  if (!persona) {
    if (req.path.startsWith("/api")) res.status(401).json({ error: "DEMO", message: "/__demo에서 접속할 사람을 고르세요." });
    else res.redirect("/__demo");
    return;
  }
  const n = nodes[persona.node]!;
  req.headers["x-forwarded-for"] = n.ip;
  req.headers["tailscale-user-login"] = n.login;
  next();
});

outer.use(
  createApp({
    pool: db.pool,
    whois,
    identityMode: "serve",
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
