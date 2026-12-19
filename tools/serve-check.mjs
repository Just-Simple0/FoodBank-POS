#!/usr/bin/env node
// Tailscale Serve가 접속한 기기의 tailnet IP를 앱에 넘겨주는지 확인하는 시험 도구.
// 설치할 것 없이 Node만 있으면 된다. 데이터는 아무 데도 보내지 않고 이 창에만 보여 준다.
//
// 사용법(메인 PC, PowerShell 창 두 개):
//   1) node tools/serve-check.mjs            ← 이 시험 서버(127.0.0.1:3999)
//   2) tailscale serve 3999                  ← 다른 창. 나오는 https://... 주소를 확인
//   3) 다른 PC(또는 휴대폰)의 브라우저에서 그 주소를 연다. 메인 PC 자신에서도 한 번 연다.
//   4) 이 창에 나온 "결과" 줄을 알려 주세요. 끝나면 두 창 모두 Ctrl+C.
//
// 옵션: --port 3999, --tailscale "C:\Program Files\Tailscale\tailscale.exe"

import { execFile } from "node:child_process";
import http from "node:http";
import net from "node:net";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    port: { type: "string", default: "3999" },
    tailscale: { type: "string", default: "tailscale" },
  },
});
const port = Number(values.port);
const tailscaleBin = values.tailscale;

function normalize(ip) {
  let s = String(ip ?? "").trim();
  if (s.toLowerCase().startsWith("::ffff:") && net.isIPv4(s.slice(7))) s = s.slice(7);
  return s;
}

function isTailnet(ip) {
  const s = normalize(ip);
  if (net.isIPv4(s)) {
    const [a, b] = s.split(".").map(Number);
    return a === 100 && b >= 64 && b <= 127;
  }
  return s.toLowerCase().startsWith("fd7a:115c:a1e0:");
}

function whois(ip) {
  return new Promise((resolve) => {
    execFile(tailscaleBin, ["whois", "--json", ip], { timeout: 5000, windowsHide: true }, (err, stdout) => {
      if (err) return resolve({ error: err.code === "ENOENT" ? "tailscale 실행 파일을 못 찾음(--tailscale로 경로 지정)" : "whois 실패" });
      try {
        const j = JSON.parse(stdout);
        resolve({
          node: (j.Node?.ComputedName || j.Node?.Name || "").split(".")[0],
          os: j.Node?.Hostinfo?.OS ?? "",
          hasStableId: Boolean(j.Node?.StableID),
          tagged: Array.isArray(j.Node?.Tags) && j.Node.Tags.length > 0,
          login: j.UserProfile?.LoginName ?? "",
        });
      } catch {
        resolve({ error: "whois 결과를 읽지 못함" });
      }
    });
  });
}

const server = http.createServer(async (req, res) => {
  if (req.url === "/favicon.ico") {
    res.writeHead(204).end();
    return;
  }
  const remote = normalize(req.socket.remoteAddress);
  const xff = req.headers["x-forwarded-for"];
  const xffList = String(xff ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const last = xffList.at(-1);
  const login = req.headers["tailscale-user-login"];

  const lines = [];
  lines.push(`시각: ${new Date().toISOString()}`);
  lines.push(`소켓 주소(앱이 보는 상대): ${remote}`);
  lines.push(`X-Forwarded-For: ${xff ?? "(없음)"}`);
  lines.push(`X-Forwarded-Proto: ${req.headers["x-forwarded-proto"] ?? "(없음)"}`);
  lines.push(`Host: ${req.headers.host ?? "(없음)"} (앱은 IP, localhost, *.ts.net, PUBLIC_HOST만 받음)`);
  lines.push(`Tailscale-User-Login 헤더: ${login ? "있음" : "없음"}`);

  let verdict;
  if (last && isTailnet(last)) {
    const w = await whois(last);
    if (w.error) {
      lines.push(`whois(${last}): ${w.error}`);
      verdict = "IP는 넘어옴. whois만 확인 필요";
    } else {
      lines.push(`whois(${last}): 기기 ${w.node || "?"}, OS ${w.os || "?"}, StableID ${w.hasStableId ? "있음" : "없음"}, 태그 ${w.tagged ? "있음" : "없음"}`);
      lines.push(`whois 계정과 헤더 계정 일치: ${login && w.login && w.login.toLowerCase() === String(login).toLowerCase() ? "예" : "아니오"}`);
      verdict = "serve 방식 가능 (IDENTITY_MODE=serve)";
    }
  } else if (isTailnet(remote)) {
    verdict = "Serve를 거치지 않은 직접 접속입니다. tailscale serve 주소(https://...)로 다시 열어 주세요";
  } else {
    verdict = "Serve가 접속 IP를 넘기지 않음 → direct 방식 필요 (IDENTITY_MODE=direct)";
  }
  lines.push(`결과: ${verdict}`);

  const text = lines.join("\n");
  console.log(`\n${text}`);
  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
  res.end(`${text}\n\n이 내용은 메인 PC의 시험 창에도 나와 있어요.\n`);
});

server.listen(port, "127.0.0.1", () => {
  console.log(`시험 서버: http://127.0.0.1:${port}`);
  console.log(`다른 창에서: tailscale serve ${port}`);
  console.log("그다음 다른 기기의 브라우저에서 serve 주소(https://...)를 여세요. 끝나면 Ctrl+C.");
});
