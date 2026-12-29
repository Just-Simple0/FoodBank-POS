import assert from "node:assert/strict";
import fs from "node:fs";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { directUrl, startDirectHttps } from "../src/tailscale/https.js";
import { fetchCert, parseSelf, readSelf, type TailscaleExec } from "../src/tailscale/self.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const CERT = fs.readFileSync(path.join(here, "fixtures", "test-cert.pem"));
/** 이름이 바뀐 뒤의 인증서(같은 키). */
const MOVED_CERT = fs.readFileSync(path.join(here, "fixtures", "test-cert-moved.pem"));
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

const OLD = { ip: "100.64.0.7", dnsName: "main-pc.example.ts.net" };
const NEW = { ip: "100.64.0.9", dnsName: "new-pc.example.ts.net" };
const running = (self: { ip: string; dnsName: string }) => ({ BackendState: "Running", Self: { TailscaleIPs: [self.ip], DNSName: `${self.dnsName}.` } });

/** 시험하는 동안 상태를 바꿀 수 있는 가짜 Tailscale. noCert에 든 이름은 인증서를 받지 못한다. */
function fakeTailscale() {
  const ts = {
    status: running(OLD) as unknown,
    noCert: new Set<string>(),
    /** 정하면 인증서 받기가 이것이 끝날 때까지 기다린다. */
    certGate: null as Promise<void> | null,
    checks: 0,
    certs: [] as string[],
    exec: (async (args) => {
      if (args[0] === "status") {
        ts.checks++;
        return { code: 0, stdout: JSON.stringify(ts.status), stderr: "" };
      }
      const name = args.at(-1)!;
      const file = (flag: string) => args[args.indexOf(flag) + 1]!;
      ts.certs.push(name);
      await ts.certGate;
      if (ts.noCert.has(name)) {
        // 쓰다 만 파일이 남는 실패까지 흉내 낸다.
        fs.writeFileSync(file("--cert-file"), "쓰다 만 인증서");
        return { code: 1, stdout: "", stderr: "HTTPS is disabled" };
      }
      fs.writeFileSync(file("--cert-file"), name === NEW.dnsName ? MOVED_CERT : CERT);
      fs.writeFileSync(file("--key-file"), KEY);
      return { code: 0, stdout: "", stderr: "" };
    }) as TailscaleExec,
  };
  return ts;
}

/** 그 포트의 서버가 내미는 인증서의 이름. 듣지 않으면 null. */
function certName(port: number): Promise<string | null> {
  return new Promise((resolve) => {
    const req = https.get({ host: "127.0.0.1", port, path: "/", rejectUnauthorized: false, agent: false }, (res) => {
      const cert = (res.socket as import("node:tls").TLSSocket).getPeerCertificate();
      res.resume().on("end", () => resolve(String(cert.subject.CN)));
    });
    req.on("error", () => resolve(null));
  });
}

function follower(ts: ReturnType<typeof fakeTailscale>, over: Partial<Parameters<typeof startDirectHttps>[0]> = {}) {
  const logs: string[] = [];
  const moves: unknown[] = [];
  const dir = tempDir();
  const h = startDirectHttps({
    handler: (_req, res) => res.end("ok"),
    exec: ts.exec,
    dir,
    port: 0,
    bindHost: "127.0.0.1",
    log: (m) => logs.push(m),
    onMove: (self) => moves.push(self),
    retryMs: 5,
    watchMs: 5,
    closeGraceMs: 30,
    ...over,
  });
  /** 상태를 몇 번 더 볼 때까지 기다린다(그사이 아무 일도 없는지 보려고). */
  const moreChecks = async (n = 3) => {
    const from = ts.checks;
    await waitUntil(() => ts.checks >= from + n, "상태를 몇 번 더 보기");
  };
  return { h, dir, logs, moves, moreChecks };
}

describe("듣기 시작한 뒤 Tailscale 이름·주소가 바뀌면 따라간다", () => {
  it("계정을 바꿔 이름과 주소가 모두 바뀌면 새 인증서로 새 주소에서 열고 옛 서버를 닫는다", async () => {
    const ts = fakeTailscale();
    const { h, dir, logs, moves, moreChecks } = follower(ts);
    try {
      assert.deepEqual(await h.ready, OLD);
      const before = h.port()!;
      ts.status = running(NEW);
      await waitUntil(() => moves.length > 0, "새 주소로 옮기기");
      assert.deepEqual(moves, [NEW]);
      assert.notEqual(h.port(), before);
      assert.equal(await certName(h.port()!), NEW.dnsName);
      assert.equal(await certName(before), null);
      await moreChecks();
      assert.equal(moves.length, 1);
      assert.deepEqual(ts.certs, [OLD.dnsName, NEW.dnsName]);
      assert.deepEqual(logs, []);
      // 따로 받아 둔 파일은 제자리로 옮긴다.
      assert.deepEqual(fs.readdirSync(dir).sort(), ["cert.pem", "key.pem"]);
      assert.deepEqual(fs.readFileSync(path.join(dir, "cert.pem")), MOVED_CERT);
    } finally {
      await h.stop();
    }
  });

  it("주소만 바뀌면 쓰던 인증서로 새 주소에서 다시 듣는다", async () => {
    const ts = fakeTailscale();
    const { h, moves } = follower(ts);
    try {
      await h.ready;
      const before = h.port()!;
      ts.status = running({ ...OLD, ip: NEW.ip });
      await waitUntil(() => moves.length > 0, "새 주소로 옮기기");
      assert.deepEqual(moves, [{ ...OLD, ip: NEW.ip }]);
      assert.notEqual(h.port(), before);
      assert.equal(await certName(h.port()!), OLD.dnsName);
      assert.equal(await certName(before), null);
      assert.deepEqual(ts.certs, [OLD.dnsName]);
    } finally {
      await h.stop();
    }
  });

  it("이름만 바뀌면 서버는 그대로 두고 인증서만 바꿔 끼운다. 그 뒤의 갱신은 새 이름으로 한다", async () => {
    const ts = fakeTailscale();
    const { h, moves } = follower(ts, { renewMs: 40 });
    try {
      await h.ready;
      const before = h.port()!;
      ts.status = running({ ...OLD, dnsName: NEW.dnsName });
      await waitUntil(() => moves.length > 0, "새 이름으로 바꾸기");
      assert.equal(h.port(), before);
      assert.equal(await certName(before), NEW.dnsName);
      const from = ts.certs.length;
      await waitUntil(() => ts.certs.length >= from + 2, "인증서 갱신");
      assert.deepEqual([...new Set(ts.certs.slice(from))], [NEW.dnsName]);
      assert.equal(h.port(), before);
    } finally {
      await h.stop();
    }
  });

  it("로그아웃했거나 Tailscale이 답하지 않으면 그대로 두고 한 번만 적는다. 같은 계정으로 돌아오면 이어서 쓴다", async () => {
    const ts = fakeTailscale();
    const { h, logs, moves, moreChecks } = follower(ts);
    try {
      await h.ready;
      const before = h.port()!;
      ts.status = { BackendState: "NeedsLogin" };
      await moreChecks(4);
      assert.equal(logs.length, 1);
      assert.match(logs[0]!, /상태를 확인하지 못했어요/);
      assert.equal((await get(before)).body, "ok");
      ts.status = running(OLD);
      await moreChecks();
      assert.equal(h.port(), before);
      assert.equal((await get(before)).body, "ok");
      assert.equal(logs.length, 1);
      assert.deepEqual(moves, []);
      // 나갔다가 다른 계정으로 들어오면 옮긴다.
      ts.status = { BackendState: "NeedsLogin" };
      await moreChecks();
      ts.status = running(NEW);
      await waitUntil(() => moves.length > 0, "새 주소로 옮기기");
      assert.equal(await certName(h.port()!), NEW.dnsName);
    } finally {
      await h.stop();
    }
  });

  it("로그아웃했다 같은 주소로 돌아왔는데 듣던 자리에 닿지 않으면 다시 연다", async () => {
    const ts = fakeTailscale();
    const asked: string[] = [];
    const { h, logs, moves, moreChecks } = follower(ts, {
      answers: async (host, port) => {
        asked.push(`${host}:${port}`);
        return false;
      },
    });
    try {
      await h.ready;
      const before = h.port()!;
      await moreChecks();
      assert.deepEqual(asked, []);
      ts.status = { BackendState: "NeedsLogin" };
      await moreChecks();
      assert.equal(h.port(), before);
      ts.status = running(OLD);
      await waitUntil(() => logs.some((l) => l.includes("다시 열었어요")), "다시 열기");
      assert.equal((await get(h.port()!)).body, "ok");
      assert.equal(asked.length, 1);
      assert.deepEqual(moves, []);
    } finally {
      await h.stop();
    }
  });

  it("새 이름의 인증서를 못 받는 동안은 옛 서버와 옛 이름의 갱신을 지키고, 받으면 옮긴다", async () => {
    const ts = fakeTailscale();
    ts.noCert.add(NEW.dnsName);
    const { h, dir, logs, moves } = follower(ts, { renewMs: 30 });
    try {
      await h.ready;
      const before = h.port()!;
      ts.status = running(NEW);
      await waitUntil(() => ts.certs.filter((c) => c === NEW.dnsName).length >= 3, "새 인증서를 여러 번 받아 보기");
      const renewals = ts.certs.filter((c) => c === OLD.dnsName).length;
      await waitUntil(() => ts.certs.filter((c) => c === OLD.dnsName).length > renewals + 1, "옛 이름의 인증서 갱신");
      assert.equal(h.port(), before);
      assert.equal((await get(before)).body, "ok");
      assert.deepEqual(fs.readFileSync(path.join(dir, "cert.pem")), CERT);
      assert.equal(logs.length, 1);
      assert.ok(logs[0]!.includes(NEW.dnsName) && logs[0]!.includes("HTTPS 인증서를 켜세요"));
      assert.deepEqual(moves, []);
      ts.noCert.clear();
      await waitUntil(() => moves.length > 0, "새 주소로 옮기기");
      assert.equal(await certName(h.port()!), NEW.dnsName);
      assert.equal(logs.length, 1);
    } finally {
      await h.stop();
    }
  });

  it("옛 서버에 남은 연결(쉬는 것, 답을 못 받은 것, TLS를 맺다 만 것)은 기다렸다가 끊는다", async () => {
    const ts = fakeTailscale();
    let asked = 0;
    const { h, moves } = follower(ts, {
      handler: (req, res) => {
        if (req.url === "/stuck") asked++;
        else res.end("ok");
      },
    });
    const agent = new https.Agent({ keepAlive: true, rejectUnauthorized: false });
    const raw = new net.Socket();
    try {
      await h.ready;
      const port = h.port()!;
      let closed = 0;
      const done = () => closed++;
      https.get({ host: "127.0.0.1", port, path: "/", agent }, (res) => {
        res.socket.once("close", done);
        res.resume();
      });
      https.get({ host: "127.0.0.1", port, path: "/stuck", rejectUnauthorized: false, agent: false }).on("error", done);
      raw.on("error", () => undefined).once("close", done);
      await new Promise<void>((r) => raw.connect(port, "127.0.0.1", () => r()));
      await waitUntil(() => asked === 1, "답을 기다리는 요청 보내기");
      ts.status = running(NEW);
      await waitUntil(() => moves.length > 0, "새 주소로 옮기기");
      await waitUntil(() => closed === 3, "옛 연결 끊기");
    } finally {
      agent.destroy();
      raw.destroy();
      await h.stop();
    }
  });

  it("옮기려고 인증서를 기다리는 중에 멈추면 바로 끝나고, 뒤늦게 새 서버를 열지 않는다", async () => {
    const ts = fakeTailscale();
    const { h, logs, moves } = follower(ts);
    await h.ready;
    const before = h.port()!;
    let release = () => {};
    ts.certGate = new Promise<void>((r) => (release = r));
    ts.status = running(NEW);
    await waitUntil(() => ts.certs.includes(NEW.dnsName), "새 인증서 받기 시작");
    await h.stop();
    assert.equal(await certName(before), null);
    release();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(h.port(), null);
    assert.deepEqual(moves, []);
    assert.deepEqual(logs, []);
  });

  /** 그동안 듣기 시작한 서버를 모두 본다. 돌려받은 함수로 되돌린다. */
  function spyListen(seen: (server: net.Server) => void): () => void {
    const listen = net.Server.prototype.listen;
    net.Server.prototype.listen = function (this: net.Server, ...args: unknown[]) {
      this.once("listening", () => seen(this));
      return (listen as (...a: unknown[]) => net.Server).apply(this, args);
    } as typeof listen;
    return () => {
      net.Server.prototype.listen = listen;
    };
  }

  it("듣던 서버가 오류로 멈추면 앱을 끝내지 않고 같은 주소에서 다시 연다", async () => {
    const spare = net.createServer();
    await new Promise<void>((r) => spare.listen(0, "127.0.0.1", () => r()));
    const port = (spare.address() as net.AddressInfo).port;
    await new Promise<void>((r) => spare.close(() => r()));
    const opened: net.Server[] = [];
    const restore = spyListen((s) => opened.push(s));
    const { h, logs, moves } = follower(fakeTailscale(), { port });
    try {
      await h.ready;
      opened[0]!.emit("error", Object.assign(new Error("accept"), { code: "ENETDOWN" }));
      await waitUntil(() => opened.length === 2 && logs.length === 2, "다시 열기");
      assert.ok(logs[0]!.includes("ENETDOWN"));
      assert.equal(h.port(), port);
      assert.equal((await get(port)).body, "ok");
      assert.deepEqual(moves, []);
    } finally {
      restore();
      await h.stop();
    }
  });

  it("옮기는 사이 어느 때에 멈춰도 듣는 서버를 남기지 않는다", async () => {
    // 듣기 시작한 포트를 모두 적어 두고, 멈춘 뒤에 하나도 받지 않는지 본다.
    const ports = new Set<number>();
    const restore = spyListen((s) => ports.add((s.address() as net.AddressInfo).port));
    try {
      for (let wait = 0; wait < 12; wait++) {
        const ts = fakeTailscale();
        const { h } = follower(ts, { watchMs: 1 });
        await h.ready;
        ts.status = running(NEW);
        // 멈추는 때를 조금씩 늦춘다: 상태 읽기, 인증서, 듣기, 옛 서버 닫기.
        await waitUntil(() => ts.certs.includes(NEW.dnsName), "새 인증서 받기 시작");
        for (let i = 0; i < wait; i++) await new Promise((r) => setImmediate(r));
        await h.stop();
        assert.equal(h.port(), null);
      }
    } finally {
      restore();
    }
    assert.ok(ports.size >= 12);
    assert.deepEqual(new Set(await Promise.all([...ports].map(certName))), new Set([null]));
  });
});
