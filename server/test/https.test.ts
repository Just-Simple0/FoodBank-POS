import assert from "node:assert/strict";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { directUrl, startDirectHttps } from "../src/tailscale/https.js";
import { fetchCert, parseSelf, readSelf, type TailscaleExec } from "../src/tailscale/self.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const CERT = fs.readFileSync(path.join(here, "fixtures", "test-cert.pem"));
const KEY = fs.readFileSync(path.join(here, "fixtures", "test-key.pem"));

const RUNNING = {
  BackendState: "Running",
  Self: { TailscaleIPs: ["fd7a:115c:a1e0::7", "100.64.0.7"], DNSName: "Main-PC.example.ts.net." },
};

const dirs: string[] = [];
after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});
function tempDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "pos-https-"));
  dirs.push(d);
  return path.join(d, "tls");
}

/** status는 statuses를 차례로 돌려주고(마지막은 계속), cert는 시험 인증서를 파일로 쓴다. */
function fakeExec(statuses: unknown[], certFails = 0, brokenWrites = 0) {
  const calls: string[][] = [];
  let i = 0;
  let fails = certFails;
  let broken = brokenWrites;
  const exec: TailscaleExec = async (args) => {
    calls.push(args);
    if (args[0] === "status") {
      const s = statuses[Math.min(i++, statuses.length - 1)];
      return { code: 0, stdout: JSON.stringify(s), stderr: "" };
    }
    if (args[0] === "cert") {
      if (fails > 0) {
        fails--;
        return { code: 1, stdout: "", stderr: "your Tailscale account does not support getting TLS certs; HTTPS is disabled" };
      }
      // brokenWrites만큼은 성공했다고 하면서 읽을 수 없는 파일을 남긴다(쓰다 만 파일 등).
      const bad = broken > 0;
      if (bad) broken--;
      fs.writeFileSync(args[args.indexOf("--cert-file") + 1]!, bad ? "깨진 인증서" : CERT);
      fs.writeFileSync(args[args.indexOf("--key-file") + 1]!, bad ? "깨진 키" : KEY);
      return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: "unknown" };
  };
  return { exec, calls };
}

function get(port: number): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = https.get({ host: "127.0.0.1", port, path: "/", ca: CERT, servername: "main-pc.example.ts.net" }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
  });
}

// 느린 컴퓨터(CI의 Windows 등)에서도 흔들리지 않게 시간을 재지 않고 될 때까지 기다린다.
async function waitUntil(done: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (done()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`5초를 기다려도 되지 않았어요: ${what}`);
}

describe("메인 PC의 tailnet 주소·이름", () => {
  it("status에서 IPv4 tailnet 주소와 ts.net 이름을 꺼낸다(끝 점·대문자 정리)", () => {
    assert.deepEqual(parseSelf(RUNNING), { ip: "100.64.0.7", dnsName: "main-pc.example.ts.net" });
  });

  it("로그인 전, MagicDNS 꺼짐, tailnet 밖 주소면 모른다", () => {
    assert.equal(parseSelf({ ...RUNNING, BackendState: "NeedsLogin" }), null);
    assert.equal(parseSelf({ ...RUNNING, Self: { ...RUNNING.Self, DNSName: "" } }), null);
    assert.equal(parseSelf({ ...RUNNING, Self: { ...RUNNING.Self, DNSName: "main-pc.example.com." } }), null);
    assert.equal(parseSelf({ ...RUNNING, Self: { ...RUNNING.Self, TailscaleIPs: ["192.0.2.7"] } }), null);
    assert.equal(parseSelf(null), null);
  });

  it("tailscale이 없거나 결과가 깨졌으면 무엇이 문제인지 알려 준다", async () => {
    const missing = await readSelf(async () => ({ code: 127, stdout: "", stderr: "tailscale 실행 파일을 찾지 못했어요(tailscale)." }));
    assert.ok("problem" in missing && missing.problem.includes("찾지 못했어요"));
    const broken = await readSelf(async () => ({ code: 0, stdout: "{", stderr: "" }));
    assert.ok("problem" in broken && broken.problem.includes("읽지 못했어요"));
    const off = await readSelf(async () => ({ code: 0, stdout: JSON.stringify({ BackendState: "Stopped" }), stderr: "" }));
    assert.ok("problem" in off && off.problem.includes("MagicDNS"));
  });

  it("인증서가 꺼져 있으면 관리 콘솔에서 켜라고 안내한다", async () => {
    const { exec } = fakeExec([RUNNING], 1);
    const msg = await fetchCert(exec, "main-pc.example.ts.net", "c.pem", "k.pem");
    assert.ok(msg?.includes("HTTPS 인증서를 켜세요"));
  });

  it("주소는 443이면 포트를 붙이지 않는다", () => {
    const self = { ip: "100.64.0.7", dnsName: "main-pc.example.ts.net" };
    assert.equal(directUrl(self, 443), "https://main-pc.example.ts.net/");
    assert.equal(directUrl(self, 8443), "https://main-pc.example.ts.net:8443/");
  });
});

describe("direct 방식 HTTPS", () => {
  it("Tailscale이 켜질 때까지 기다렸다가 인증서를 받아 HTTPS로 듣는다", async () => {
    const { exec, calls } = fakeExec([{ BackendState: "Starting" }, RUNNING], 1);
    const logs: string[] = [];
    const dir = tempDir();
    const h = startDirectHttps({ handler: (_req, res) => res.end("ok"), exec, dir, port: 0, bindHost: "127.0.0.1", log: (m) => logs.push(m), retryMs: 5 });
    try {
      const self = await h.ready;
      assert.deepEqual(self, { ip: "100.64.0.7", dnsName: "main-pc.example.ts.net" });
      const r = await get(h.port()!);
      assert.equal(r.body, "ok");
      // 같은 문제는 한 번만 적는다. Tailscale 준비 안 됨 → 인증서 꺼짐 순서로 두 번.
      assert.equal(logs.length, 2);
      assert.ok(logs[1]?.includes("HTTPS 인증서를 켜세요"));
      const cert = calls.find((c) => c[0] === "cert")!;
      assert.equal(cert.at(-1), "main-pc.example.ts.net");
      assert.equal(cert[cert.indexOf("--cert-file") + 1], path.join(dir, "cert.pem"));
      assert.ok(fs.existsSync(path.join(dir, "key.pem")));
    } finally {
      await h.stop();
    }
  });

  it("인증서를 주기마다 다시 받아 끊지 않고 바꿔 끼운다", async () => {
    const { exec, calls } = fakeExec([RUNNING]);
    const h = startDirectHttps({ handler: (_req, res) => res.end("ok"), exec, dir: tempDir(), port: 0, bindHost: "127.0.0.1", log: () => undefined, retryMs: 5, renewMs: 10 });
    try {
      await h.ready;
      const port = h.port()!;
      await waitUntil(() => calls.filter((c) => c[0] === "cert").length >= 3, "인증서를 두 번 더 받기");
      assert.equal((await get(port)).body, "ok");
      assert.equal(h.port(), port);
    } finally {
      await h.stop();
    }
  });

  it("포트를 다른 프로그램이 쓰면 알리고 기다린다", async () => {
    const busy = https.createServer({ cert: CERT, key: KEY });
    await new Promise<void>((r) => busy.listen(0, "127.0.0.1", () => r()));
    const port = (busy.address() as { port: number }).port;
    const logs: string[] = [];
    const { exec } = fakeExec([RUNNING]);
    const h = startDirectHttps({ handler: (_req, res) => res.end("ok"), exec, dir: tempDir(), port, bindHost: "127.0.0.1", log: (m) => logs.push(m), retryMs: 5 });
    try {
      await waitUntil(() => logs.length > 0, "포트를 못 연다고 알리기");
      await new Promise((r) => setTimeout(r, 40)); // 다시 해 봐도 같은 말을 되풀이하지 않는지
      assert.equal(h.port(), null);
      assert.equal(logs.length, 1);
      assert.ok(logs[0]?.includes("tailscale serve"));
      await new Promise<void>((r) => busy.close(() => r()));
      await h.ready;
      assert.equal(h.port(), port);
    } finally {
      busy.close();
      await h.stop();
    }
  });

  it("받은 인증서를 읽지 못하면 앱을 끝내지 않고 다시 받아 연다", async () => {
    const { exec, calls } = fakeExec([RUNNING], 0, 1);
    const logs: string[] = [];
    const h = startDirectHttps({ handler: (_req, res) => res.end("ok"), exec, dir: tempDir(), port: 0, bindHost: "127.0.0.1", log: (m) => logs.push(m), retryMs: 5 });
    try {
      const self = await h.ready;
      assert.equal(self?.dnsName, "main-pc.example.ts.net");
      assert.equal((await get(h.port()!)).body, "ok");
      assert.equal(calls.filter((c) => c[0] === "cert").length, 2);
      assert.equal(logs.length, 1);
      assert.ok(logs[0]?.includes("인증서를 읽지 못했어요"));
    } finally {
      await h.stop();
    }
  });

  it("예상하지 못한 오류(tailscale 실행 실패 등)도 다시 시도한다", async () => {
    const { exec: inner } = fakeExec([RUNNING]);
    let thrown = false;
    const exec: TailscaleExec = async (args, timeoutMs) => {
      if (!thrown) {
        thrown = true;
        throw new Error("spawn EPERM");
      }
      return inner(args, timeoutMs);
    };
    const logs: string[] = [];
    const h = startDirectHttps({ handler: (_req, res) => res.end("ok"), exec, dir: tempDir(), port: 0, bindHost: "127.0.0.1", log: (m) => logs.push(m), retryMs: 5 });
    try {
      assert.equal((await h.ready)?.ip, "100.64.0.7");
      assert.ok(logs[0]?.includes("spawn EPERM"));
    } finally {
      await h.stop();
    }
  });

  it("듣기 전에 멈추면 기다리지 않고 끝난다", async () => {
    const { exec } = fakeExec([{ BackendState: "NeedsLogin" }]);
    const h = startDirectHttps({ handler: (_req, res) => res.end("ok"), exec, dir: tempDir(), port: 0, bindHost: "127.0.0.1", log: () => undefined, retryMs: 60_000 });
    await new Promise((r) => setTimeout(r, 10));
    await h.stop();
    assert.equal(await h.ready, null);
    assert.equal(h.port(), null);
  });
});
