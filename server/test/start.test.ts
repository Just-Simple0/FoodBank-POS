import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { createTestDb } from "./helpers/db.js";

/** pos start를 정말 띄워 본다. tailscale은 파일에 설정을 적기만 하는 가짜로 바꾸고, 아무것도 인터넷에 열지 않는다. 이름은 예시 값. */

const HOST = "main-pc.example.ts.net";
const cli = path.resolve(import.meta.dirname, "..", "src", "cli.ts");
let db: Awaited<ReturnType<typeof createTestDb>>;
let tmp: string;
let envFile: string;
let state: string;
let fake: string;

/** 가짜 tailscale. 켠 설정은 파일에 남고(--bg), 부를 때마다 바깥 포트가 열려 있었는지 함께 적는다. */
const FAKE = `#!${process.execPath}
const fs = require("fs"), net = require("net");
const file = ${JSON.stringify("STATE")}, args = process.argv.slice(2);
const s = JSON.parse(fs.readFileSync(file, "utf8"));
const probe = net.connect(s.port, "127.0.0.1");
const go = (held) => {
  probe.destroy();
  const key = "${HOST}:443";
  s.calls.push([args[0] === "status" ? "status" : args.includes("status") ? "config" : args.includes("off") ? "off" : "on", held]);
  if (args.includes("off")) s.config = {};
  else if (args.includes("--bg")) s.config = { TCP: { 443: { HTTPS: true } }, Web: { [key]: { Handlers: { "/": { Proxy: args.at(-1) } } } }, AllowFunnel: { [key]: true } };
  fs.writeFileSync(file, JSON.stringify(s));
  if (args[0] === "status") console.log(JSON.stringify({ BackendState: "Running", Self: { DNSName: "${HOST}.", TailscaleIPs: ["100.64.0.7"], CapMap: { https: null, funnel: null } } }));
  else console.log(JSON.stringify(s.config));
};
probe.once("connect", () => go(true));
probe.once("error", () => go(false));
`;

/** 이 파일에서 이미 고른 포트. 닫은 포트를 운영체제가 바로 다시 주기도 한다. */
const taken = new Set<number>();
async function freePort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  if (taken.has(port)) return freePort();
  taken.add(port);
  return port;
}

const readState = () => JSON.parse(fs.readFileSync(state, "utf8")) as { calls: [string, boolean][]; config: { Web?: object } };
const until = async (what: string, ok: () => boolean) => {
  for (let i = 0; i < 400; i++) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`기다리던 일이 없었어요: ${what}`);
};

before(async () => {
  db = await createTestDb();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-start-"));
  envFile = path.join(tmp, "pos.env");
  state = path.join(tmp, "ts.json");
  fake = path.join(tmp, "tailscale.cjs");
  fs.writeFileSync(fake, FAKE.replace('"STATE"', JSON.stringify(state)), { mode: 0o755 });
});
after(async () => {
  await db.drop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** 지난번에 켠 우리 Funnel이 남아 있는 상태. */
function leftOpen(publicPort: number): void {
  const key = `${HOST}:443`;
  fs.writeFileSync(state, JSON.stringify({ port: publicPort, calls: [], config: { TCP: { "443": { HTTPS: true } }, Web: { [key]: { Handlers: { "/": { Proxy: `http://127.0.0.1:${publicPort}` } } } }, AllowFunnel: { [key]: true } } }));
}

function start(port: number, publicPort: number, dbUrl = db.url): { child: ChildProcess; out: () => string; ended: Promise<number | null> } {
  fs.writeFileSync(envFile, `DATABASE_URL=${dbUrl}\nPORT=${port}\nPUBLIC_PORT=${publicPort}\nPUBLIC_ACCESS=on\nUPDATE_CHECK=off\n`);
  const child = spawn(process.execPath, ["--import", "tsx", cli, "start"], { env: { ...process.env, POS_ENV_FILE: envFile, TAILSCALE_BIN: fake } });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  return { child, out: () => out, ended: new Promise((r) => child.once("close", (code) => r(code))) };
}

describe("앱 켜고 끄기(pos start)", () => {
  it("바깥 포트를 잡은 뒤에 Tailscale을 보고, 끌 때는 포트를 놓기 전에 Funnel을 끈다. 다시 켜면 저절로 연다", async () => {
    const port = await freePort();
    const publicPort = await freePort();
    fs.writeFileSync(state, JSON.stringify({ port: publicPort, calls: [], config: {} }));
    for (let i = 0; i < 2; i++) {
      const app = start(port, publicPort);
      try {
        await until("앱 주소", () => app.out().includes(`https://${HOST}`));
        const moved = await new Promise<http.IncomingMessage>((ok, no) => http.get({ host: "127.0.0.1", port, path: "/admin", headers: { Host: `localhost:${port}`, Accept: "text/html" } }, (r) => (r.resume(), ok(r))).once("error", no));
        // 화면을 빌드하지 않은 곳(CI의 서버 시험)에는 화면이 없어 404다.
        if (moved.statusCode !== 404) assert.equal(moved.headers.location, `http://127.0.0.1:${port}/admin`);
      } finally {
        app.child.kill("SIGTERM");
      }
      assert.equal(await app.ended, 0, app.out());
      assert.doesNotMatch(app.out(), /닫지 못했어요/);
    }
    const s = readState();
    assert.ok(s.calls.every(([, held]) => held), "늘 포트를 잡은 채로 부른다");
    assert.deepEqual(s.calls.map(([c]) => c).filter((c) => c === "on" || c === "off"), ["on", "off", "on", "off"]);
    assert.deepEqual(s.config, {});
  });

  it("켜지 못하면(정전 뒤에 DB가 맞지 않는 등) 지난번에 켜 둔 Funnel을 닫는다", async () => {
    const publicPort = await freePort();
    leftOpen(publicPort);
    // 아직 적용하지 않은 변경이 있는 것처럼 번호만 바꿔 둔다.
    const rename = (from: string, to: string) => db.pool.query("UPDATE schema_migrations SET version = $2 WHERE version = $1", [from, to]);
    await rename("011", "x11");
    try {
      const app = start(await freePort(), publicPort);
      assert.equal(await app.ended, 1);
      assert.match(app.out(), /pos migrate를 먼저/);
      assert.deepEqual(readState().config, {});
    } finally {
      await rename("x11", "011");
    }
  });

  it("DB에 연결하지 못해 켜지 못할 때도 지난번에 켜 둔 Funnel을 닫는다", async () => {
    const publicPort = await freePort();
    leftOpen(publicPort);
    const app = start(await freePort(), publicPort, `postgres://pos@127.0.0.1:${await freePort()}/pos`);
    assert.equal(await app.ended, 1);
    assert.match(app.out(), /ECONNREFUSED/);
    assert.deepEqual(readState().config, {});
  });
});
