import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { AccessHub } from "../src/access-hub.js";
import { createApp } from "../src/app.js";
import type { Pool } from "../src/db.js";
import { finishPublic, LEFT_FUNNEL, publicAnswers, publicSettings, type PublicSetupDeps } from "../src/ops/public-setup.js";
import { closeOurFunnel, fileAddressStore, PublicAccess, type AddressStore, type PublicAccessDeps } from "../src/public-access.js";
import { exposesLocalPort, funnelConsentUrl, funnelOpen, funnelUse, parseFunnelNode, turnOurFunnelOff } from "../src/tailscale/funnel.js";
import type { TailscaleExec } from "../src/tailscale/self.js";

/**
 * 다른 PC가 여는 주소(Tailscale Funnel). tailscale은 부르지 않고, 아무것도 인터넷에 열지 않는다.
 * 가짜 tailscaled는 tailscale 소스(1.106.8의 ipn/serve.go, cmd/tailscale/cli/serve_v2.go)의 설정 모양과 규칙을 따른다. 이름은 모두 예시 값.
 */

const HOST = "main-pc.example.ts.net";
const T = { host: HOST, publicPort: 3001 };
const proxy = (to: string) => ({ Handlers: { "/": { Proxy: to } } });
const OURS = { TCP: { "443": { HTTPS: true } }, Web: { [`${HOST}:443`]: proxy("http://127.0.0.1:3001") }, AllowFunnel: { [`${HOST}:443`]: true } };

type Config = { TCP?: Record<string, object>; Web?: Record<string, { Handlers: Record<string, object> }>; AllowFunnel?: Record<string, boolean>; Foreground?: Record<string, object> };

function fakeTailscale(init: Partial<{ host: string; state: string; allowed: boolean; config: Config; down: string; dead: boolean; onFails: string }> = {}) {
  const w = { host: HOST, state: "Running", allowed: true, config: {} as Config, down: "", dead: false, onFails: "", ...init };
  const calls: string[] = [];
  const exec: TailscaleExec = async (args) => {
    const r = (code: number, stdout = "", stderr = "") => ({ code, stdout, stderr });
    if (w.down) return r(127, "", w.down);
    if (w.dead) return r(1, "", "failed to connect to local tailscaled");
    if (args[0] === "status") {
      return r(0, JSON.stringify({ BackendState: w.state, Self: { DNSName: w.host ? `${w.host}.` : "", TailscaleIPs: ["100.64.0.7"], CapMap: w.allowed ? { https: null, funnel: null } : { https: null } } }));
    }
    if (args.join(" ") === "funnel status --json") return r(0, JSON.stringify(w.config, null, 2));
    calls.push(args.join(" "));
    const key = `${w.host}:443`;
    if (args.includes("off")) {
      assert.ok(args.includes("--set-path=/"), "다른 경로까지 지우지 않는다");
      delete w.config.Web?.[key]?.Handlers["/"];
      if (!Object.keys(w.config.Web?.[key]?.Handlers ?? {}).length) {
        delete w.config.Web?.[key];
        delete w.config.TCP?.["443"];
        delete w.config.AllowFunnel?.[key];
      }
      return r(0);
    }
    if (w.onFails) return r(1, "", w.onFails);
    if (!w.allowed) return r(1, "\nFunnel is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/funnel?node=nEXAMPLE\n\n");
    w.config.TCP = { ...w.config.TCP, "443": { HTTPS: true } };
    w.config.Web = { ...w.config.Web, [key]: { Handlers: { ...w.config.Web?.[key]?.Handlers, "/": { Proxy: args.at(-1)! } } } };
    w.config.AllowFunnel = { ...w.config.AllowFunnel, [key]: true };
    return r(0, `Available on the internet:\n\nhttps://${w.host}/\n`);
  };
  return { w, calls, exec };
}

const ON = "funnel --bg --https=443 http://127.0.0.1:3001";
const OFF = "funnel --https=443 --set-path=/ off";

describe("Funnel 설정 읽기", () => {
  it("이 PC의 이름과, 관리 콘솔에서 허용했는지", () => {
    const self = { DNSName: "Main-PC.example.ts.net.", TailscaleIPs: ["100.64.0.7"] };
    assert.deepEqual(parseFunnelNode({ BackendState: "Running", Self: { ...self, CapMap: { https: null, funnel: null } } }), { host: HOST, signedIn: true, allowed: true });
    // 예전 tailscale은 Capabilities로 준다.
    assert.equal(parseFunnelNode({ BackendState: "Running", Self: { ...self, Capabilities: ["https", "funnel"] } }).allowed, true);
    assert.equal(parseFunnelNode({ BackendState: "Running", Self: { ...self, CapMap: { funnel: null } } }).allowed, false);
    assert.deepEqual(parseFunnelNode({ BackendState: "NeedsLogin", Self: self }), { host: null, signedIn: false, allowed: false });
    assert.deepEqual(parseFunnelNode(null), { host: null, signedIn: false, allowed: false });
  });

  it("443이 비었는지, 우리 것인지, 남의 것인지", () => {
    assert.equal(funnelUse(null, T), "off");
    assert.equal(funnelUse({}, T), "off");
    assert.equal(funnelUse(OURS, T), "on");
    // tailnet 안에만 열려 있거나(serve), 이름이 바뀌기 전의 우리 것은 다시 켜면 된다.
    assert.equal(funnelUse({ ...OURS, AllowFunnel: undefined }, T), "off");
    assert.equal(funnelUse(OURS, { ...T, host: "new-pc.example.ts.net" }), "off");
    // 다른 포트의 설정은 상관없다.
    assert.equal(funnelUse({ TCP: { "8443": { HTTPS: true } }, Web: { [`${HOST}:8443`]: proxy("http://127.0.0.1:9000") } }, T), "off");

    const web = (w: object) => ({ TCP: { "443": { HTTPS: true } }, Web: w });
    for (const [why, c] of Object.entries({
      "남의 앱": web({ [`${HOST}:443`]: proxy("http://127.0.0.1:9000") }),
      "예전 serve 방식의 POS": web({ [`${HOST}:443`]: proxy("http://127.0.0.1:3000") }),
      "다른 경로만": web({ [`${HOST}:443`]: { Handlers: { "/files": { Path: "C:\\share" } } } }),
      "TCP로 넘기기": { TCP: { "443": { TCPForward: "127.0.0.1:3001" } } },
      "HTTP로 듣기": { TCP: { "443": { HTTP: true } } },
      "창에서 도는 serve": { ...OURS, Foreground: { abc: { TCP: { "443": { HTTPS: true } } } } },
      "다른 PC의 3001": web({ [`${HOST}:443`]: proxy("http://192.0.2.9:3001") }),
    })) {
      assert.equal(funnelUse(c, T), "conflict", why);
    }
    // 이미 열려 있는데 누가 경로를 더한 것으로 쓰던 PC를 끊지 않는다.
    assert.equal(funnelUse({ ...OURS, Web: { [`${HOST}:443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:3001" }, "/files": { Path: "C:\\share" } } } } }, T), "on");
  });

  it("메인 PC 전용 포트로 넘기는 설정은 어디에 있든 알아챈다", () => {
    assert.equal(exposesLocalPort(OURS, 3000), false);
    assert.equal(exposesLocalPort(null, 3000), false);
    for (const to of ["http://127.0.0.1:3000", "http://localhost:3000/pos", "https+insecure://[::1]:3000", "3000", "localhost:3000", "http://0.0.0.0:3000/"]) {
      assert.ok(exposesLocalPort({ Web: { [`${HOST}:8443`]: proxy(to) } }, 3000), to);
    }
    assert.ok(exposesLocalPort({ TCP: { "10000": { TCPForward: "127.0.0.1:3000" } } }, 3000));
    assert.ok(exposesLocalPort({ Foreground: { x: { TCP: { "443": { TCPForward: "localhost:3000" } } } } }, 3000));
    assert.ok(exposesLocalPort({ Services: { "svc:x": { TCP: { "80": { TCPForward: "127.0.0.1:3000" } } } } }, 3000));
    assert.equal(exposesLocalPort({ Web: { a: proxy("http://192.0.2.9:3000") }, TCP: { "1": { TCPForward: "127.0.0.1:30001" } } }, 3000), false);
  });

  it("끌 때는 우리 것만, / 경로만 끈다. 못 끄면 까닭을 알린다", async () => {
    const a = fakeTailscale({ config: structuredClone({ ...OURS, Web: { [`${HOST}:443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:3001" }, "/files": { Path: "C:\\share" } } } } }) });
    assert.equal(await turnOurFunnelOff(a.exec, [3001]), "off");
    assert.deepEqual(a.calls, [OFF]);
    assert.deepEqual(Object.keys(a.w.config.Web![`${HOST}:443`]!.Handlers), ["/files"]);
    assert.equal(await turnOurFunnelOff(a.exec, [3001]), "none");
    const b = fakeTailscale({ config: { TCP: { "443": { HTTPS: true } }, Web: { [`${HOST}:443`]: proxy("http://127.0.0.1:9000") } } });
    assert.equal(await turnOurFunnelOff(b.exec, [3001]), "none");
    assert.deepEqual(b.calls, []);
    const stuck: TailscaleExec = async (args) => (args.includes("off") ? { code: 1, stdout: "", stderr: "Access denied" } : fakeTailscale({ config: structuredClone(OURS) }).exec(args, 0));
    assert.match(((await turnOurFunnelOff(stuck, [3001])) as { problem: string }).problem, /Access denied/);
  });

  it("허용 링크는 아직 허용하지 않았을 때만 tailscale에 묻고, Tailscale 사이트의 것만 받는다", async () => {
    const a = fakeTailscale({ allowed: false });
    assert.equal(await funnelConsentUrl(a.exec, 3001), "https://login.tailscale.com/f/funnel?node=nEXAMPLE");
    assert.deepEqual(a.calls, [ON]);
    assert.deepEqual(a.w.config, {});
    // 이미 허용했으면 켜는 명령을 부르지 않는다(그대로 열려 버린다).
    const b = fakeTailscale();
    assert.equal(await funnelConsentUrl(b.exec, 3001), null);
    const c = fakeTailscale({ state: "NeedsLogin", allowed: false });
    assert.equal(await funnelConsentUrl(c.exec, 3001), null);
    assert.deepEqual([...b.calls, ...c.calls], []);
    const evil: TailscaleExec = async (args) => (args[0] === "funnel" ? { code: 0, stdout: "https://login.tailscale.com.example.org/f/x", stderr: "" } : a.exec(args, 0));
    assert.equal(await funnelConsentUrl(evil, 3001), null);
  });
});

/** 요청마다 DB를 보지 않는 곳만 시험하므로 가짜로 충분하다. */
const NO_DB = { query: async () => ({ rows: [] }) } as unknown as Pool;

function access(ts: ReturnType<typeof fakeTailscale>, over: Partial<PublicAccessDeps> = {}) {
  const hub = new AccessHub(NO_DB);
  const log: string[] = [];
  const saved: { value: ReturnType<AddressStore["read"]> } = { value: { url: null, changedAt: null } };
  const port = { opens: true, open: 0 };
  const clock = { now: Date.parse("2026-12-29T09:00:00Z") };
  const deps: PublicAccessDeps = {
    enabled: true,
    publicPort: 3001,
    localPort: 3000,
    hub,
    exec: () => ts.exec,
    listen: async () => {
      if (!port.opens) return null;
      port.open++;
      return { close: async () => void port.open-- };
    },
    store: { read: () => saved.value, write: (v) => void (saved.value = v) },
    log: (m) => log.push(m),
    now: () => new Date(clock.now),
    ...over,
  };
  return { a: new PublicAccess(deps), hub, log, saved, port, clock, deps };
}

describe("앱 주소 지키기", () => {
  it("꺼 두면 포트도 Funnel도 열지 않는다. 전에 켜 둔 우리 Funnel이 남아 있으면 끈다", async () => {
    const ts = fakeTailscale();
    const t = access(ts, { enabled: false });
    await t.a.check();
    assert.deepEqual(t.a.view(), { state: "off", url: null, changedAt: null });
    assert.deepEqual([ts.calls, t.port.open, t.hub.publicOrigin], [[], 0, null]);
    // 등록 링크를 만들려 하면 무엇을 할지 알려 준다.
    assert.match(t.hub.noAddress, /메인 PC에서만.*pos public-access on/);
    ts.w.config = structuredClone(OURS);
    await t.a.check();
    assert.deepEqual(ts.calls, [OFF]);
    assert.equal(t.a.view().state, "off");
    // 남이 443에 둔 것은 건드리지 않는다.
    ts.w.config = { TCP: { "443": { HTTPS: true } }, Web: { [`${HOST}:443`]: proxy("http://127.0.0.1:9000") } };
    await t.a.check();
    assert.deepEqual(ts.calls, [OFF]);
    // Tailscale이 없어도 조용하다.
    ts.w.down = "tailscale 실행 파일을 찾지 못했어요.";
    await t.a.check();
    assert.equal(t.a.view().state, "off");
  });

  it("켜면 포트를 먼저 열고 Funnel을 바깥 포트로 켠다. 다음부터는 보기만 한다", async () => {
    const ts = fakeTailscale();
    const order: string[] = [];
    const t = access(ts, { listen: async () => (order.push(`포트(${ts.calls.length})`), { close: async () => undefined }) });
    assert.equal(t.a.view().state, "checking");
    assert.match(t.hub.noAddress, /잠시 뒤 다시/);
    await t.a.check();
    assert.deepEqual(order, ["포트(0)"]);
    assert.deepEqual(ts.calls, [ON]);
    assert.equal(t.hub.publicOrigin, `https://${HOST}`);
    assert.deepEqual(t.a.view(), { state: "on", url: `https://${HOST}`, changedAt: null });
    await t.a.check();
    await t.a.check();
    assert.deepEqual([ts.calls.length, order.length], [1, 1]);
    assert.equal(t.log.filter((l) => l.includes(HOST)).length, 1);
    // 누가 끄면 다시 켠다(책임자가 끄는 것은 설정의 PUBLIC_ACCESS=off).
    ts.w.config = {};
    await t.a.check();
    assert.deepEqual(ts.calls, [ON, ON]);
  });

  it("이름이 바뀌면 새 주소로 다시 켜고, 언제 바뀌었는지와 예전 주소를 남긴다(다시 시작해도)", async () => {
    const ts = fakeTailscale();
    const t = access(ts);
    await t.a.check();
    // 계정을 바꾸면 설정도 그 계정의 것(빈 것)이 된다.
    ts.w.host = "main-pc.other-example.ts.net";
    ts.w.config = {};
    t.clock.now += 60_000;
    await t.a.check();
    assert.equal(t.hub.publicOrigin, "https://main-pc.other-example.ts.net");
    const want = { state: "on", url: "https://main-pc.other-example.ts.net", changedAt: "2026-12-29T09:01:00.000Z", previousUrl: `https://${HOST}` };
    assert.deepEqual(t.a.view(), want);
    assert.equal(t.port.open, 1, "포트는 그대로");
    const again = access(ts, { store: t.deps.store });
    assert.equal(again.a.view().url, want.url);
    await again.a.check();
    assert.deepEqual(again.a.view(), want);

    // 새 이름에서 아직 허용하지 않았으면 예전 이름으로도 받지 않는다.
    ts.w.host = "main-pc.third-example.ts.net";
    ts.w.config = {};
    ts.w.allowed = false;
    await t.a.check();
    assert.equal(t.hub.publicOrigin, null);
    assert.equal(t.a.view().state, "not_allowed");
    assert.equal(t.a.view().url, want.url);
  });

  it("443을 남이 쓰면 덮어쓰지 않고 알린다. 비면 저절로 켠다", async () => {
    const theirs: Config = { TCP: { "443": { HTTPS: true } }, Web: { [`${HOST}:443`]: proxy("http://127.0.0.1:9000") } };
    const ts = fakeTailscale({ config: structuredClone(theirs) });
    const t = access(ts);
    await t.a.check();
    assert.equal(t.a.view().state, "conflict");
    assert.match(t.a.view().message!, /다른 설정/);
    assert.equal(t.hub.noAddress, t.a.view().message);
    assert.deepEqual([ts.calls, ts.w.config, t.hub.publicOrigin, t.port.open], [[], theirs, null, 1], "포트는 잡아 두되 주소가 없으니 모두 거절한다");
    ts.w.config = {};
    await t.a.check();
    assert.equal(t.a.view().state, "on");
    assert.ok(!("message" in t.a.view()));
  });

  it("바깥 포트를 다른 프로그램이 쓰면 켜지 않고, 이미 이어져 있으면 끊는다", async () => {
    const ts = fakeTailscale();
    const t = access(ts);
    t.port.opens = false;
    await t.a.check();
    assert.equal(t.a.view().state, "failed");
    assert.match(t.a.view().message!, /3001번 포트/);
    assert.deepEqual(ts.calls, []);
    ts.w.config = structuredClone(OURS);
    await t.a.check();
    assert.deepEqual(ts.calls, [OFF]);
    assert.equal(t.hub.publicOrigin, null);
  });

  it("바깥 포트는 Tailscale을 보기 전에 잡는다. Tailscale이 답하지 않아도 잡아 둔다", async () => {
    const ts = fakeTailscale({ config: structuredClone(OURS) });
    const order: string[] = [];
    const exec: TailscaleExec = (args, ms) => (order.push(args[0]!), ts.exec(args, ms));
    const t = access(ts, { exec: () => exec, listen: async () => (order.push("포트"), { close: async () => undefined }) });
    await t.a.check();
    assert.equal(order[0], "포트");
    const down = access(fakeTailscale({ down: "tailscale 실행 파일을 찾지 못했어요." }));
    await down.a.check();
    assert.deepEqual([down.a.view().state, down.port.open, down.hub.publicOrigin], ["no_tailscale", 1, null]);
  });

  it("PUBLIC_PORT를 바꿔도 예전 포트로 켜 둔 것을 우리 것으로 알아보고 새 포트로 옮긴다", async () => {
    const ts = fakeTailscale();
    const t = access(ts);
    await t.a.check();
    assert.equal(t.saved.value.port, 3001);
    const moved = access(ts, { publicPort: 3105, store: t.deps.store });
    await moved.a.check();
    assert.deepEqual(ts.calls, [ON, OFF, "funnel --bg --https=443 http://127.0.0.1:3105"]);
    assert.deepEqual([moved.a.view().state, t.saved.value.port, "port" in moved.a.view()], ["on", 3105, false]);
    // 끄기로 하면서 번호까지 바꿨어도 끈다. 끄고 나면 잊는다(나중에 남이 그 번호로 연 것을 끄지 않게).
    const off = access(ts, { enabled: false, publicPort: 3200, store: t.deps.store });
    await off.a.check();
    assert.equal(ts.calls.at(-1), OFF);
    assert.deepEqual([ts.w.config.Web, "port" in t.saved.value], [{}, false]);
    // 앱 밖에서 끌 때도 같다.
    const store = { read: () => ({ url: null, changedAt: null, port: 3001 }), write: () => undefined };
    assert.equal(await closeOurFunnel(fakeTailscale({ config: structuredClone(OURS) }).exec, 3105, store), "off");
    assert.equal(await closeOurFunnel(fakeTailscale({ config: structuredClone(OURS) }).exec, 3105, { ...store, read: () => ({ url: null, changedAt: null }) }), "none");
  });

  it("켜 둔 뒤에 콘솔의 허용이 없어지면 알리되 주소는 끊지 않는다. 다시 허용하면 돌아온다", async () => {
    const ts = fakeTailscale();
    const t = access(ts);
    await t.a.check();
    ts.w.allowed = false;
    await t.a.check();
    assert.deepEqual([t.a.view().state, t.a.view().url, t.hub.publicOrigin], ["not_allowed", `https://${HOST}`, `https://${HOST}`]);
    assert.match(t.a.view().message!, /허용이 꺼졌어요/);
    assert.deepEqual(ts.calls, [ON]);
    ts.w.allowed = true;
    await t.a.check();
    assert.deepEqual([t.a.view().state, ts.calls], ["on", [ON]]);
  });

  it("허용 전이면 켜는 명령을 부르지 않는다. 켰다는데 안 켜졌으면 까닭을 알린다", async () => {
    const ts = fakeTailscale({ allowed: false });
    const t = access(ts);
    await t.a.check();
    assert.deepEqual([t.a.view().state, ts.calls.length], ["not_allowed", 0]);
    ts.w.allowed = true;
    ts.w.onFails = "Unable to turn on Funnel while shields-up is enabled";
    await t.a.check();
    assert.equal(t.a.view().state, "failed");
    assert.match(t.a.view().message!, /shields-up/);
    assert.equal(t.hub.publicOrigin, null);
  });

  it("Tailscale이 잠깐 답하지 않아도 쓰던 PC를 끊지 않는다. 로그인 전이면 까닭을 알린다", async () => {
    const ts = fakeTailscale();
    const t = access(ts);
    await t.a.check();
    ts.w.dead = true;
    await t.a.check();
    assert.deepEqual([t.a.view().state, t.hub.publicOrigin, t.port.open], ["no_tailscale", `https://${HOST}`, 1]);
    ts.w.dead = false;
    await t.a.check();
    assert.equal(t.a.view().state, "on");
    const out = access(fakeTailscale({ state: "NeedsLogin" }));
    await out.a.check();
    assert.match(out.a.view().message!, /로그인/);
    const noDns = access(fakeTailscale({ host: "" }));
    await noDns.a.check();
    assert.match(noDns.a.view().message!, /MagicDNS/);
  });

  it("메인 PC 전용 포트를 밖으로 이은 설정을 보면 켜져 있든 꺼져 있든 알린다. 바깥 포트를 그 포트로 정할 수는 없다", async () => {
    for (const enabled of [true, false]) {
      const ts = fakeTailscale({ config: { TCP: { "8443": { HTTPS: true } }, Web: { [`${HOST}:8443`]: proxy("http://127.0.0.1:3000") } } });
      const t = access(ts, { enabled });
      await t.a.check();
      await t.a.check();
      assert.equal(t.a.view().localPortExposed, true);
      assert.equal(t.log.filter((l) => l.startsWith("주의:")).length, 1);
      ts.w.config = {};
      await t.a.check();
      assert.ok(!("localPortExposed" in t.a.view()));
      assert.ok(ts.calls.every((c) => !c.includes(":3000")));
    }
    assert.throws(() => access(fakeTailscale(), { localPort: 3001 }), /달라야 해요/);
  });

  it("앱을 끄면 도는 명령을 그만두고, Funnel을 끈 다음 포트를 놓는다. 다시 켜지면 저절로 연다", async () => {
    const ts = fakeTailscale();
    let signal: AbortSignal | undefined;
    const closed: number[] = [];
    const t = access(ts, {
      exec: (s) => ((signal ??= s), ts.exec),
      everyMs: 5,
      listen: async () => ({ close: async () => void closed.push(ts.calls.length) }),
    });
    t.a.start();
    for (let i = 0; i < 200 && t.a.view().state !== "on"; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(t.a.view().state, "on");
    ts.w.config = {};
    for (let i = 0; i < 200 && ts.calls.length < 2; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(ts.calls.length, 2, "주기마다 다시 본다");
    await t.a.stop();
    assert.equal(signal!.aborted, true);
    assert.deepEqual([ts.calls.slice(2), closed], [[OFF], [3]], "끈 다음에 놓는다");
    assert.ok(!t.log.some((l) => l.includes("닫지 못했어요")));
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(ts.calls.length, 3);
    const again = access(ts, { store: t.deps.store });
    await again.a.check();
    assert.deepEqual([again.a.view().state, ts.calls.at(-1)], ["on", ON]);
  });

  it("앱을 끌 때 Tailscale이 답하지 않으면 기다리다 그만두고 끈다. 남의 443과, 꺼 둔 앱은 건드리지 않는다", async () => {
    const ts = fakeTailscale();
    let hang = false;
    const signals: AbortSignal[] = [];
    const t = access(ts, { offMs: 30, exec: (s) => (signals.push(s), (args, ms) => (hang ? new Promise(() => undefined) : ts.exec(args, ms))) });
    await t.a.check();
    hang = true;
    const at = Date.now();
    await t.a.stop();
    assert.ok(Date.now() - at < 2000);
    assert.deepEqual([t.port.open, signals.at(-1)!.aborted], [0, true]);
    assert.match(t.log.at(-1)!, /닫지 못했어요/);

    const theirs = fakeTailscale({ config: { TCP: { "443": { HTTPS: true } }, Web: { [`${HOST}:443`]: proxy("http://127.0.0.1:9000") }, AllowFunnel: { [`${HOST}:443`]: true } } });
    const c = access(theirs);
    await c.a.check();
    await c.a.stop();
    const off = access(theirs, { enabled: false });
    await off.a.check();
    await off.a.stop();
    assert.deepEqual(theirs.calls, []);
    // 우리 것이 아니라 못 껐는데 443이 열려 있는지는 이것으로 안다(pos public-access off의 안내).
    assert.equal(funnelOpen(theirs.w.config), true);
    assert.equal(funnelOpen({ Foreground: { x: { AllowFunnel: { [`${HOST}:443`]: true } } } }), true);
    for (const x of [null, {}, { AllowFunnel: { [`${HOST}:8443`]: true, [`${HOST}:443`]: false } }]) assert.equal(funnelOpen(x), false);
  });

  it("주소가 바뀌면 앱은 다시 시작하지 않고 새 이름만 받는다", async () => {
    const ts = fakeTailscale();
    let server: http.Server | null = null;
    const t = access(ts, {
      listen: async () => {
        server = createApp({ pool: NO_DB, origin: "public", hub: t.hub, logError: () => undefined }).listen(0, "127.0.0.1");
        await new Promise((r) => server!.once("listening", r));
        return { close: () => new Promise<void>((r) => server!.close(() => r())) };
      },
    });
    const status = (host: string) =>
      new Promise<number>((resolve, reject) => {
        http.get({ port: (server!.address() as AddressInfo).port, host: "127.0.0.1", path: "/api/me", headers: { Host: host }, agent: false }, (r) => (r.resume(), resolve(r.statusCode!))).on("error", reject);
      });
    try {
      await t.a.check();
      assert.deepEqual([await status(HOST), await status("new-pc.example.ts.net")], [401, 421]);
      ts.w.host = "new-pc.example.ts.net";
      await t.a.check();
      assert.deepEqual([await status(HOST), await status("new-pc.example.ts.net"), await status("localhost")], [421, 401, 421]);
    } finally {
      await t.a.stop();
    }
  });

  it("마지막 주소는 파일에 적는다. 깨졌거나 없으면 모르는 것으로", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pos-address-"));
    try {
      const file = path.join(dir, "public-address.json");
      const s = fileAddressStore(file);
      assert.deepEqual(s.read(), { url: null, changedAt: null });
      const v = { url: `https://${HOST}`, changedAt: "2026-12-29T09:00:00.000Z", previousUrl: "https://old-pc.example.ts.net", port: 3001 };
      s.write(v);
      assert.deepEqual(s.read(), v);
      fs.writeFileSync(file, "{");
      assert.deepEqual(s.read(), { url: null, changedAt: null });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("창에서 여는 앱 주소(pos prepare)", () => {
  function prepare(ts: ReturnType<typeof fakeTailscale>, over: Partial<PublicSetupDeps> & { yes?: string } = {}) {
    const did: string[] = [];
    const { yes = "y", ...rest } = over;
    const deps: PublicSetupDeps = {
      log: () => undefined,
      ask: async (q) => (did.push(/y를/.test(q) ? "묻기" : "허용 기다리기"), /y를/.test(q) ? yes : ""),
      sleep: async () => undefined,
      exec: ts.exec,
      open: async (url) => {
        did.push(`열기 ${url}`);
        ts.w.allowed = true;
      },
      settings: { access: false, publicPort: 3001 },
      turnOn: async () => (did.push("켜기"), null),
      answers: async (url) => (did.push(`보기 ${url}`), true),
      ...rest,
    };
    return { did, run: () => finishPublic(deps) };
  }

  it("그냥 Enter면 아무것도 하지 않는다", async () => {
    const ts = fakeTailscale({ allowed: false });
    const t = prepare(ts, { yes: "" });
    assert.deepEqual(await t.run(), []);
    assert.deepEqual([t.did, ts.calls], [["묻기"], []]);
  });

  it("y면 허용 페이지 → 설정 → 주소 확인", async () => {
    const t = prepare(fakeTailscale({ allowed: false }));
    assert.deepEqual(await t.run(), []);
    assert.deepEqual(t.did, ["묻기", "열기 https://login.tailscale.com/f/funnel?node=nEXAMPLE", "허용 기다리기", "켜기", `보기 https://${HOST}/`]);
  });

  it("이미 열기로 했으면 묻지 않는다. 허용하지 않으면 남은 일로, 로그인 전이면 건너뛴다", async () => {
    const t = prepare(fakeTailscale({ allowed: false }), { settings: { access: true, publicPort: 3001 }, open: async () => undefined });
    assert.deepEqual(await t.run(), [LEFT_FUNNEL]);
    assert.deepEqual(t.did, ["허용 기다리기"]);
    const out = prepare(fakeTailscale({ state: "NeedsLogin" }));
    assert.deepEqual([await out.run(), out.did], [[], []]);
    const bad = prepare(fakeTailscale(), { turnOn: async () => "쓰지 못함" });
    assert.equal((await bad.run()).length, 1);
    assert.ok(!bad.did.some((d) => d.startsWith("보기")));
  });

  it("그 주소에서 답하는 것이 우리 앱인지 본다", async () => {
    const answer = (status: number, body: string) => (async () => new Response(body, { status })) as unknown as typeof fetch;
    assert.equal(await publicAnswers("https://main-pc.example.ts.net/", answer(401, '{"error":"DEVICE_SESSION"}')), true);
    for (const [s, b] of [[200, "{}"], [401, "{}"], [421, '{"error":"BAD_HOST"}'], [502, "<html>"]] as const) assert.equal(await publicAnswers("https://main-pc.example.ts.net/", answer(s, b)), false);
    assert.equal(await publicAnswers("https://main-pc.example.ts.net/", (async () => Promise.reject(new Error("x"))) as unknown as typeof fetch), false);
  });

  it("설정 파일의 값은 앱과 같게 읽는다", () => {
    assert.deepEqual(publicSettings({}), { access: false, publicPort: 3001, appPort: 3000 });
    assert.deepEqual(publicSettings({ PUBLIC_ACCESS: "on", PORT: "3001" }), { access: true, publicPort: 3002, appPort: 3001 });
    assert.deepEqual(publicSettings({ PUBLIC_ACCESS: "off", PUBLIC_PORT: "3105", PORT: "x" }), { access: false, publicPort: 3105, appPort: 3000 });
  });
});
