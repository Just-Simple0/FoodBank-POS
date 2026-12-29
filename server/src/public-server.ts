import http from "node:http";
import type { Socket } from "node:net";
import type { AccessHub } from "./access-hub.js";
import { cookieNames, readCookie } from "./cookies.js";

/** 등록 안 된 쪽이 함께 쓸 수 있는 연결 수. 넘으면 그 가운데 가장 오래된 것을 끊는다. */
export const STRANGERS_MAX = 500;

/**
 * 바깥 포트의 서버. 누구나 연결할 수 있으므로 요청을 아주 천천히 보내며 연결을 붙잡는 것을 오래 기다리지 않는다.
 * 여기의 시간은 요청을 받는 시간과 아무것도 오가지 않는 시간이다. 답을 만들고 보내는 시간에는 한도가 없어 백업처럼 오래 받는 것도 끊기지 않는다.
 */
export function publicServer(app: http.RequestListener, hub: AccessHub): http.Server {
  // 시간이 넘은 요청을 찾는 간격. 기본은 30초라 한도를 짧게 둔 뜻이 없다.
  const server = http.createServer({ connectionsCheckingInterval: 5_000 }, app);
  server.headersTimeout = 15_000;
  // 가장 큰 요청은 고객 엑셀(8MB)이다. 느린 인터넷(1Mbps)에서도 올라간다.
  server.requestTimeout = 120_000;
  server.setTimeout(5 * 60_000);
  // 사무실 PC 열 몇 대가 쓰는 수보다 훨씬 많다. 넘으면 새 연결을 받지 않는다.
  server.maxConnections = 1_000;
  // 등록 안 된 연결이 자리를 모두 차지해 등록된 PC가 못 들어오는 일이 없게 따로 센다. 어느 쪽인지는 마지막 요청의 기기 세션으로 본다
  // (중계가 한 연결을 여러 사람의 요청에 이어 쓴다). 아직 요청이 오지 않은 연결은 등록 안 된 쪽이다.
  const strangers = new Set<Socket>();
  server.on("connection", (s: Socket) => {
    strangers.add(s);
    s.once("close", () => strangers.delete(s));
    if (strangers.size <= STRANGERS_MAX) return;
    const [oldest] = strangers;
    strangers.delete(oldest!);
    oldest!.destroy();
  });
  server.prependListener("request", (req) => {
    const token = readCookie(req, cookieNames.device);
    if (token && hub.tokens.readDeviceCookie(token)) strangers.delete(req.socket);
    else if (!req.socket.destroyed) strangers.add(req.socket);
  });
  return server;
}
