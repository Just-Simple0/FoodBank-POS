import fs from "node:fs";
import https from "node:https";
import type { Socket } from "node:net";
import path from "node:path";
import { performance } from "node:perf_hooks";
import type { RequestListener } from "node:http";
import { createSecureContext } from "node:tls";
import { portInUse } from "../ops/system.js";
import { fetchCert, readSelf, type TailnetSelf, type TailscaleExec } from "./self.js";

export interface DirectHttpsOptions {
  handler: RequestListener;
  exec: TailscaleExec;
  /** 인증서·키 파일을 둘 폴더(관리자·SYSTEM만 읽는 데이터 폴더 안). */
  dir: string;
  port: number;
  log: (msg: string) => void;
  /** 이 PC의 Tailscale 이름이나 주소가 바뀌어 새 주소로 옮겼을 때. */
  onMove?: (self: TailnetSelf) => void;
  /** Tailscale이 아직 준비되지 않았을 때 다시 볼 간격. */
  retryMs?: number;
  /** 듣기 시작한 뒤 이 PC의 Tailscale 이름과 주소가 그대로인지 볼 간격. */
  watchMs?: number;
  /** 인증서를 다시 받아 볼 간격. tailscaled는 만료가 다가올 때만 새로 받는다. */
  renewMs?: number;
  /** 서버를 닫을 때 쓰는 중인 연결을 기다려 주는 시간. 지나면 끊는다. */
  closeGraceMs?: number;
  /** 시험용. 듣는 주소를 tailnet 주소 대신 이것으로. */
  bindHost?: string;
  /** 시험용. 듣고 있는 주소에 정말 닿는지. */
  answers?: (host: string, port: number) => Promise<boolean>;
}

interface DirectHttps {
  /** 듣기 시작하면 이 PC의 이름과 주소. 그만두면 null. */
  ready: Promise<TailnetSelf | null>;
  /** 실제로 듣는 포트(시험에서 0을 줬을 때 쓴다). 듣기 전이면 null. */
  port(): number | null;
  stop(): Promise<void>;
}

const RETRY_MS = 15_000;
const WATCH_MS = 30_000;
const RENEW_MS = 24 * 60 * 60 * 1000;
const CLOSE_GRACE_MS = 10_000;

interface TlsPair {
  cert: Buffer;
  key: Buffer;
}

/** 지금 듣고 있는 서버와 그 이름·주소·인증서. */
interface Open {
  server: https.Server;
  self: TailnetSelf;
  pair: TlsPair;
}

const tlsOptions = (pair: TlsPair) => ({ ...pair, minVersion: "TLSv1.2" as const });

/**
 * direct 방식: 이 PC의 tailnet 주소에서 HTTPS로 듣는다. 신원은 소켓 상대 주소로 확인하므로 헤더를 믿지 않는다.
 * 부팅 직후 Tailscale이 아직 안 켜졌으면 켜질 때까지 기다리고, 인증서는 하루마다 다시 받아 바꿔 끼운다.
 * 듣기 시작한 뒤에도 이름과 주소를 주기마다 다시 보고, Tailscale 계정을 바꾸는 등으로 달라졌으면 새 주소로 옮긴다.
 *
 * 여는 것, 옮기는 것, 인증서 갱신은 모두 한 줄로 이어진 반복 안에서만 한다(서로 겹치지 않는다).
 */
export function startDirectHttps(o: DirectHttpsOptions): DirectHttps {
  const retryMs = o.retryMs ?? RETRY_MS;
  const watchMs = o.watchMs ?? WATCH_MS;
  const renewMs = o.renewMs ?? RENEW_MS;
  const closeGraceMs = o.closeGraceMs ?? CLOSE_GRACE_MS;
  const answers = o.answers ?? ((host: string, port: number) => portInUse(port, host));
  const files = { cert: path.join(o.dir, "cert.pem"), key: path.join(o.dir, "key.pem") };
  // 새 이름의 인증서는 따로 받아 두고, 다 옮긴 뒤에 위의 자리로 옮긴다. 도중에 실패해도 지금 이름의 파일과 섞이지 않는다.
  const nextFiles = { cert: path.join(o.dir, "next-cert.pem"), key: path.join(o.dir, "next-key.pem") };

  let stopped = false;
  let current: Open | null = null;
  /** 듣던 서버가 오류로 멈췄다. 다음에 볼 때 다시 연다. */
  let broken = false;
  /** Tailscale이 끊겼다 돌아오는 사이면 true. 돌아왔을 때 듣던 자리가 살아 있는지 한 번 본다. */
  let lost = false;
  let opening: Promise<unknown> | null = null;
  /** 듣기 시작한 서버 모두. 닫는 중이면 그 약속. */
  const servers = new Map<https.Server, { sockets: Set<Socket>; closing: Promise<void> | null }>();
  let renewAt = 0;
  let wake: (() => void) | null = null;
  let lastNote = "";

  const sleep = (ms: number) => {
    let timer: NodeJS.Timeout;
    return new Promise<void>((resolve) => {
      wake = resolve;
      timer = setTimeout(resolve, ms);
    }).finally(() => {
      clearTimeout(timer);
      wake = null;
    });
  };

  /** 볼 때마다 같은 문제를 되풀이해 적지 않는다. */
  const note = (msg: string) => {
    if (msg !== lastNote) o.log(msg);
    lastNote = msg;
  };
  const notOpen = (problem: string) => note(`HTTPS를 아직 열지 못했어요: ${problem} (${Math.round(retryMs / 1000)}초마다 다시 봐요)`);

  async function getPair(dnsName: string, to: typeof files): Promise<{ pair: TlsPair } | { problem: string }> {
    fs.mkdirSync(o.dir, { recursive: true });
    const problem = await fetchCert(o.exec, dnsName, to.cert, to.key);
    if (problem) return { problem };
    try {
      const pair = { cert: fs.readFileSync(to.cert), key: fs.readFileSync(to.key) };
      // 잘못된 인증서면 여기서 던진다.
      createSecureContext(tlsOptions(pair));
      return { pair };
    } catch (e) {
      return { problem: `인증서를 읽지 못했어요(${(e as NodeJS.ErrnoException).code ?? (e as Error).message}).` };
    }
  }

  /** 그 주소에서 듣기 시작해 current로 삼는다. 못 들으면 까닭을 돌려준다. */
  async function open(self: TailnetSelf, pair: TlsPair): Promise<string | null> {
    if (stopped) return null;
    const server = https.createServer(tlsOptions(pair), o.handler);
    const listening = new Promise<string | null>((resolve) => {
      const failed = (err: NodeJS.ErrnoException) =>
        resolve(
          `${self.ip}:${o.port}에서 듣지 못했어요(${err.code ?? err.message}). 다른 프로그램이 이 포트를 쓰는지 확인하세요(예전에 켠 tailscale serve라면 tailscale serve --https=${o.port} --set-path=/ off로 POS가 쓰던 경로만 끄고, 그 포트에 다른 경로가 남으면 HTTPS_PORT를 바꾸세요).`,
        );
      server.once("error", failed);
      server.listen(o.port, o.bindHost ?? self.ip, () => {
        const sockets = new Set<Socket>();
        servers.set(server, { sockets, closing: null });
        server.on("connection", (s: Socket) => {
          sockets.add(s);
          s.once("close", () => sockets.delete(s));
        });
        server.off("error", failed);
        // 듣는 중에 난 오류(주소가 사라짐 등)로 앱이 끝나거나, 듣지 않는 서버를 그대로 두지 않는다.
        server.on("error", (err: NodeJS.ErrnoException) => {
          if (current?.server !== server || broken) return;
          broken = true;
          o.log(`HTTPS가 멈췄어요(${err.code ?? err.message}). 곧 다시 열어요.`);
        });
        resolve(null);
      });
    });
    opening = listening.catch(() => null);
    const problem = await listening;
    opening = null;
    // 여는 사이에 멈췄으면 stop()이 이 서버까지 닫는다.
    if (problem || stopped) return problem;
    current = { server, self, pair };
    broken = false;
    return null;
  }

  /** 새 연결을 받지 않고, 쓰는 중인 연결은 잠시 기다렸다가 끊는다. 여러 번 불러도 한 번만 닫는다. */
  function close(server: https.Server): Promise<void> {
    const entry = servers.get(server);
    if (!entry) return Promise.resolve();
    entry.closing ??= new Promise<void>((resolve) => {
      const cut = setTimeout(() => {
        server.closeAllConnections();
        // TLS를 맺다 만 연결은 위에서 빠진다.
        for (const s of entry.sockets) s.destroy();
      }, closeGraceMs);
      server.close(() => {
        clearTimeout(cut);
        servers.delete(server);
        resolve();
      });
      server.closeIdleConnections();
    });
    return entry.closing;
  }

  /** 다시 읽은 이름과 주소가 지금과 다르면(또는 서버가 멈췄으면) 새 것으로 옮긴다. 못 옮기면 지금 서버를 그대로 둔다. */
  async function follow(cur: Open, self: TailnetSelf): Promise<void> {
    const renamed = self.dnsName !== cur.self.dnsName;
    const moved = renamed || self.ip !== cur.self.ip;
    if (!moved && !broken) {
      lastNote = "";
      return;
    }
    const notYet = (problem: string) =>
      note(`${moved ? `새 Tailscale 주소(${self.dnsName}, ${self.ip})로 아직 옮기지` : "HTTPS를 다시 열지"} 못했어요: ${problem} (${Math.round(watchMs / 1000)}초마다 다시 봐요)`);

    let pair = cur.pair;
    if (renamed) {
      const r = await getPair(self.dnsName, nextFiles);
      if (stopped) return;
      if ("problem" in r) return notYet(r.problem);
      pair = r.pair;
    }
    if (self.ip === cur.self.ip && !broken) {
      cur.server.setSecureContext(tlsOptions(pair));
      current = { ...cur, self, pair };
    } else {
      // 멈춘 서버는 같은 주소를 쥐고 있을 수 있어 먼저 닫는다. 주소가 바뀐 것이면 새로 연 다음에 옛 서버를 닫는다.
      if (broken) await close(cur.server);
      const problem = await open(self, pair);
      if (stopped) return;
      if (problem) return notYet(problem);
      void close(cur.server);
    }
    lastNote = "";
    if (renamed) {
      renewAt = performance.now() + renewMs;
      try {
        fs.renameSync(nextFiles.cert, files.cert);
        fs.renameSync(nextFiles.key, files.key);
      } catch {
        // 인증서는 이미 읽어 쓰고 있다. 다음에 받을 때 지금 이름으로 새로 쓴다.
      }
    }
    if (moved) o.onMove?.(self);
    else o.log("HTTPS를 다시 열었어요.");
  }

  async function renew(cur: Open): Promise<void> {
    renewAt = performance.now() + renewMs;
    const r = await getPair(cur.self.dnsName, files);
    if (stopped) return;
    if ("problem" in r) {
      o.log(`HTTPS 인증서를 새로 받지 못했어요: ${r.problem} 지금 인증서로 계속 열어 둬요.`);
      return;
    }
    cur.server.setSecureContext(tlsOptions(r.pair));
    current = { ...cur, pair: r.pair };
  }

  async function watch(): Promise<void> {
    while (!stopped) {
      await sleep(Math.max(0, Math.min(watchMs, renewAt - performance.now())));
      if (stopped) return;
      try {
        const s = await readSelf(o.exec);
        if (stopped) return;
        // 로그아웃했거나 Tailscale이 잠깐 답하지 않는 것이면 지금 서버를 그대로 둔다. 돌아오면 이어서 쓴다.
        if ("problem" in s) {
          lost = true;
          note(`Tailscale 상태를 확인하지 못했어요: ${s.problem} 지금 주소는 그대로 열어 둬요.`);
        } else {
          if (lost) {
            // 로그아웃하면 이 PC에서 그 주소가 사라진다. 같은 주소로 돌아와도 옛 자리에서는 더 받지 못할 수 있다.
            const at = current!.server.address();
            const port = at && typeof at === "object" ? at.port : o.port;
            if (!broken && !(await answers(o.bindHost ?? current!.self.ip, port))) broken = true;
            if (stopped) return;
            lost = false;
          }
          await follow(current!, s.self);
        }
        if (!stopped && performance.now() >= renewAt) await renew(current!);
      } catch (e) {
        if (!stopped) note(`Tailscale 주소를 확인하다 예상하지 못한 오류가 났어요(${(e as Error).message}). 다시 볼게요.`);
      }
    }
  }

  const ready = (async () => {
    while (!stopped) {
      try {
        const s = await readSelf(o.exec);
        if (stopped) break;
        if ("problem" in s) notOpen(s.problem);
        else {
          const r = await getPair(s.self.dnsName, files);
          if (stopped) break;
          const problem = "problem" in r ? r.problem : await open(s.self, r.pair);
          if (stopped) break;
          if (!problem) {
            lastNote = "";
            renewAt = performance.now() + renewMs;
            void watch();
            return s.self;
          }
          notOpen(problem);
        }
      } catch (e) {
        // 폴더 만들기·tailscale 실행 같은 예상 못 한 오류도 앱을 끝내지 않고 다시 시도한다.
        notOpen(`예상하지 못한 오류(${(e as Error).message}).`);
      }
      if (!stopped) await sleep(retryMs);
    }
    return null;
  })();

  return {
    ready,
    port() {
      const a = current?.server.address();
      return a && typeof a === "object" ? a.port : null;
    },
    async stop() {
      stopped = true;
      wake?.();
      // 옮기는 중이면 옛 서버와 새 서버가 함께 있을 수 있다. 여는 중이던 것까지 모두 닫는다.
      await opening;
      current = null;
      await Promise.all([...servers.keys()].map(close));
    },
  };
}

/** 주소창에 넣을 주소. 443이면 포트를 붙이지 않는다. */
export function directUrl(self: TailnetSelf, port: number): string {
  return port === 443 ? `https://${self.dnsName}/` : `https://${self.dnsName}:${port}/`;
}
