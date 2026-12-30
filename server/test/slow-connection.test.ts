import assert from "node:assert/strict";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import express from "express";
import { AccessHub } from "../src/access-hub.js";
import { createApp } from "../src/app.js";
import type { Pool } from "../src/db.js";
import { cookieNames } from "../src/cookies.js";
import { publicServer, STRANGERS_MAX } from "../src/public-server.js";

// 바깥 포트에서 요청을 아주 천천히 보내는 연결. DB는 쓰지 않는다.
const HOST = "main-pc.example.ts.net";
const NO_DB = { query: () => Promise.reject(new Error("no db")) } as unknown as Pool;
const servers: http.Server[] = [];
async function open(server: http.Server): Promise<number> {
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  return (server.address() as AddressInfo).port;
}
after(() => servers.forEach((s) => (s.closeAllConnections(), s.close())));

/** 앞부분을 보내고 every마다 한 글자씩 보탠다. 끊길 때까지 걸린 시간(ms)과 받은 글. */
function trickle(port: number, start: string, every: number): Promise<{ ms: number; got: string }> {
  return new Promise((resolve) => {
    const at = performance.now();
    let got = "";
    let timer: NodeJS.Timeout | undefined;
    // 이어지기 전에 글자를 보태면(느린 PC) 앞부분보다 먼저 나가 잘못된 요청이 된다.
    const s = net.connect(port, "127.0.0.1", () => {
      s.write(start);
      timer = setInterval(() => s.write("1"), every);
    });
    s.on("data", (d) => (got += d));
    s.on("error", () => undefined);
    s.on("close", () => (clearInterval(timer), resolve({ ms: performance.now() - at, got })));
  });
}
const head = (path: string, length: number) => `POST ${path} HTTP/1.1\r\nHost: ${HOST}\r\nContent-Type: application/json\r\nContent-Length: ${length}\r\n\r\n{"x":"`;

describe("바깥 포트의 느린 연결", () => {
  let port: number;
  let hub: AccessHub;
  before(async () => {
    hub = new AccessHub(NO_DB, { publicOrigin: `https://${HOST}` });
    port = await open(publicServer(createApp({ pool: NO_DB, hub, origin: "public", registerBodyMs: 300, logError: () => undefined }), hub));
  });

  it("등록에 쓰는 세 주소는 본문을 정한 시간 안에 다 받지 못하면 끊는다", { timeout: 10_000 }, async () => {
    const rs = await Promise.all(["/api/device/challenge", "/api/device/session", "/api/register"].map((p) => trickle(port, head(p, 1000), 20)));
    for (const r of rs) assert.ok(r.got === "" && r.ms >= 290 && r.ms < 2_000, JSON.stringify(r));
    // 제때 다 보낸 요청의 연결은 그 뒤로도 이어 쓴다.
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    const post = () =>
      new Promise<[number, boolean]>((resolve, reject) => {
        const req = http.request({ port, host: "127.0.0.1", agent, method: "POST", path: "/api/device/challenge", headers: { Host: HOST, "Content-Type": "application/json" } }, (r) => (r.resume(), r.on("end", () => resolve([r.statusCode!, req.reusedSocket]))));
        req.on("error", reject);
        req.end("{}");
      });
    assert.deepEqual(await post(), [200, false]);
    await new Promise((r) => setTimeout(r, 500));
    assert.deepEqual(await post(), [200, true]);
    agent.destroy();
  });

  it("없는 주소는 본문을 기다리지 않고 바로 답하고 끊는다", { timeout: 10_000 }, async () => {
    const start = (line: string) => `${line} HTTP/1.1\r\nHost: ${HOST}\r\nAccept: application/json\r\nContent-Length: 1000\r\n\r\nx`;
    for (const line of ["POST /", "PUT /customers", "GET /customers"]) {
      const r = await trickle(port, start(line), 20);
      assert.match(r.got, /^HTTP\/1\.1 404 /, line);
      assert.ok(r.ms < 2_000, `${line}: ${r.ms}`);
    }
  });

  it("요청을 받는 시간과 연결 수에 한도가 있다. 오래 걸리는 답은 끊지 않는다", { timeout: 30_000 }, async () => {
    const app = express();
    app.get("/slow", (_req, res) => {
      let n = 0;
      const timer = setInterval(() => (++n < 16 ? res.write("x") : (clearInterval(timer), res.end("끝"))), 500);
    });
    app.post("/body", (req, res) => void req.resume().on("end", () => res.end("ok")));
    const server = publicServer(app, hub);
    assert.ok(server.requestTimeout >= 60_000 && server.requestTimeout <= 300_000);
    assert.ok(server.headersTimeout <= 20_000);
    assert.ok(server.maxConnections >= 200);
    server.headersTimeout = 500;
    server.requestTimeout = 1_000;
    const p = await open(server);
    const slow = fetch(`http://127.0.0.1:${p}/slow`).then((r) => r.text());
    const cut = await trickle(p, head("/body", 100_000), 100);
    assert.match(cut.got, /^HTTP\/1\.1 408 /);
    assert.ok(cut.ms < 8_000, `${cut.ms}`);
    assert.equal(await slow, `${"x".repeat(15)}끝`);
  });

  it("등록 안 된 연결이 많아지면 오래된 것부터 끊어, 등록된 PC는 쓰던 것도 새로 여는 것도 된다", { timeout: 30_000 }, async () => {
    const app = express();
    // 답을 끝내지 않는 주소와 바로 답하는 주소.
    app.get("/hold", (_req, res) => void res.write("x"));
    app.get("/", (_req, res) => void res.end("ok"));
    const p = await open(publicServer(app, hub));
    const cookie = `Cookie: ${cookieNames.device}=${hub.tokens.deviceCookie(1, 0)}\r\n`;
    const all: net.Socket[] = [];
    const connect = async (path: string, headers = "") => {
      const s = net.connect(p, "127.0.0.1", () => s.write(`GET ${path} HTTP/1.1\r\nHost: ${HOST}\r\n${headers}\r\n`));
      all.push(s);
      s.on("error", () => undefined);
      await new Promise((r) => s.once("data", r).once("close", r));
      return s;
    };
    try {
      const mine = await connect("/hold", cookie);
      const oldest = await connect("/hold");
      for (let i = 0; i < STRANGERS_MAX * 2 + 100; i += 50) await Promise.all(Array.from({ length: 50 }, () => connect("/hold")));
      assert.equal(oldest.closed, true);
      assert.equal(mine.closed, false);
      const next = await connect("/", cookie);
      assert.ok(next.bytesRead > 0);
      assert.ok(all.filter((s) => !s.closed).length <= STRANGERS_MAX + 2);
    } finally {
      for (const s of all) s.destroy();
    }
  });
});
