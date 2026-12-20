import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import type { RequestListener } from "node:http";
import { fetchCert, readSelf, type TailnetSelf, type TailscaleExec } from "./self.js";

export interface DirectHttpsOptions {
  handler: RequestListener;
  exec: TailscaleExec;
  /** 인증서·키 파일을 둘 폴더(관리자·SYSTEM만 읽는 데이터 폴더 안). */
  dir: string;
  port: number;
  log: (msg: string) => void;
  /** Tailscale이 아직 준비되지 않았을 때 다시 볼 간격. */
  retryMs?: number;
  /** 인증서를 다시 받아 볼 간격. tailscaled는 만료가 다가올 때만 새로 받는다. */
  renewMs?: number;
  /** 시험용. 듣는 주소를 tailnet 주소 대신 이것으로. */
  bindHost?: string;
}

interface DirectHttps {
  /** 듣기 시작하면 이 PC의 이름과 주소. 그만두면 null. */
  ready: Promise<TailnetSelf | null>;
  /** 실제로 듣는 포트(시험에서 0을 줬을 때 쓴다). 듣기 전이면 null. */
  port(): number | null;
  stop(): Promise<void>;
}

const RETRY_MS = 15_000;
const RENEW_MS = 24 * 60 * 60 * 1000;

/**
 * direct 방식: 이 PC의 tailnet 주소에서 HTTPS로 듣는다. 신원은 소켓 상대 주소로 확인하므로 헤더를 믿지 않는다.
 * 부팅 직후 Tailscale이 아직 안 켜졌으면 켜질 때까지 기다리고, 인증서는 하루마다 다시 받아 바꿔 끼운다.
 */
export function startDirectHttps(o: DirectHttpsOptions): DirectHttps {
  const retryMs = o.retryMs ?? RETRY_MS;
  const renewMs = o.renewMs ?? RENEW_MS;
  const certFile = path.join(o.dir, "cert.pem");
  const keyFile = path.join(o.dir, "key.pem");
  let stopped = false;
  let server: https.Server | null = null;
  let timer: NodeJS.Timeout | null = null;
  let wake: (() => void) | null = null;
  let lastProblem = "";

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      wake = resolve;
      timer = setTimeout(resolve, ms);
    }).finally(() => {
      wake = null;
      timer = null;
    });

  const note = (problem: string) => {
    // 같은 문제를 15초마다 되풀이해 적지 않는다.
    if (problem !== lastProblem) o.log(`HTTPS를 아직 열지 못했어요: ${problem} (${Math.round(retryMs / 1000)}초마다 다시 봐요)`);
    lastProblem = problem;
  };

  const loadPair = () => ({ cert: fs.readFileSync(certFile), key: fs.readFileSync(keyFile) });

  async function prepare(): Promise<TailnetSelf | null> {
    fs.mkdirSync(o.dir, { recursive: true });
    while (!stopped) {
      const s = await readSelf(o.exec);
      if ("problem" in s) {
        note(s.problem);
        await sleep(retryMs);
        continue;
      }
      const certProblem = await fetchCert(o.exec, s.self.dnsName, certFile, keyFile);
      if (certProblem) {
        note(certProblem);
        await sleep(retryMs);
        continue;
      }
      return s.self;
    }
    return null;
  }

  async function listen(self: TailnetSelf): Promise<boolean> {
    let s: https.Server;
    try {
      // 파일 읽기와 TLS 초기화(잘못된 인증서 등)는 동기로 던진다. 포트 충돌처럼 다시 시도한다.
      s = https.createServer({ ...loadPair(), minVersion: "TLSv1.2" }, o.handler);
    } catch (e) {
      note(`인증서를 읽지 못했어요(${(e as NodeJS.ErrnoException).code ?? (e as Error).message}).`);
      return false;
    }
    const ok = await new Promise<boolean>((resolve) => {
      s.once("error", (err: NodeJS.ErrnoException) => {
        note(`${self.ip}:${o.port}에서 듣지 못했어요(${err.code ?? err.message}). 다른 프로그램이 이 포트를 쓰는지 확인하세요(예전에 켠 tailscale serve라면 tailscale serve --https=${o.port} --set-path=/ off로 POS가 쓰던 경로만 끄고, 그 포트에 다른 경로가 남으면 HTTPS_PORT를 바꾸세요).`);
        resolve(false);
      });
      s.listen(o.port, o.bindHost ?? self.ip, () => resolve(true));
    });
    if (ok) server = s;
    return ok;
  }

  async function renewLoop(self: TailnetSelf) {
    while (!stopped) {
      await sleep(renewMs);
      if (stopped || !server) return;
      const problem = await fetchCert(o.exec, self.dnsName, certFile, keyFile);
      if (problem) {
        o.log(`HTTPS 인증서를 새로 받지 못했어요: ${problem} 지금 인증서로 계속 열어 둬요.`);
        continue;
      }
      try {
        server.setSecureContext({ ...loadPair(), minVersion: "TLSv1.2" });
      } catch (e) {
        o.log(`새 HTTPS 인증서를 읽지 못했어요: ${(e as Error).message}`);
      }
    }
  }

  const ready = (async () => {
    while (!stopped) {
      try {
        const self = await prepare();
        if (!self) return null;
        if (await listen(self)) {
          lastProblem = "";
          void renewLoop(self);
          return self;
        }
      } catch (e) {
        // 폴더 만들기·tailscale 실행 같은 예상 못 한 오류도 앱을 끝내지 않고 다시 시도한다.
        note(`예상하지 못한 오류(${(e as Error).message}).`);
      }
      await sleep(retryMs);
    }
    return null;
  })();

  return {
    ready,
    port() {
      const a = server?.address();
      return a && typeof a === "object" ? a.port : null;
    },
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      wake?.();
      await ready.catch(() => null);
      const s = server;
      server = null;
      if (s) {
        const closed = new Promise<void>((resolve) => s.close(() => resolve()));
        s.closeIdleConnections();
        await closed;
      }
    },
  };
}

/** 주소창에 넣을 주소. 443이면 포트를 붙이지 않는다. */
export function directUrl(self: TailnetSelf, port: number): string {
  return port === 443 ? `https://${self.dnsName}/` : `https://${self.dnsName}:${port}/`;
}
