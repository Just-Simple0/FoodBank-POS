import fs from "node:fs";
import path from "node:path";
import { HOST_SLOT, KIT_CMD_HEADER, KIT_MARKER, KIT_PS, PORT_SLOT } from "./staff-kit-script.js";

/**
 * `pos staff-kit`(#52): 메인 PC 주소를 넣은 사무실 PC 준비 파일을 만든다. 다른 사무실 PC에서 더블클릭하면
 * Tailscale 설치부터 바탕화면 바로가기까지 차례로 한다. 비밀값·계정·이름은 넣지 않는다.
 */

export const KIT_FILE = "직원PC-준비.cmd";

export interface KitAddress {
  host: string;
  port: number;
}

/**
 * 스크립트에 넣을 메인 PC 주소. 소문자·숫자·붙임표로 된 *.ts.net 이름과 포트만 받는다
 * (따옴표·빈칸·$ 등이 들어갈 자리가 없어 명령을 끼워 넣을 수 없다). 아니면 null.
 */
export function parseKitAddress(raw: string): KitAddress | null {
  const m = /^https:\/\/([a-z0-9.-]{1,253})(?::([1-9][0-9]{0,4}))?\/?$/i.exec(raw.trim());
  if (!m) return null;
  const host = m[1]!.toLowerCase();
  const labels = host.split(".");
  if (labels.length < 4 || !host.endsWith(".ts.net")) return null;
  if (!labels.every((l) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l))) return null;
  const port = m[2] ? Number(m[2]) : 443;
  if (port > 65535) return null;
  return { host, port };
}

/** 준비 파일 전체. cmd는 CRLF여야 하고, 한글은 PowerShell이 UTF-8로 읽는 본문에만 있다. */
export function renderStaffKit(raw: string): string {
  const a = parseKitAddress(raw);
  if (!a) throw new Error("메인 PC 주소가 올바르지 않아요. 예: https://main-pc.example.ts.net/");
  const body = KIT_PS.replace(HOST_SLOT, a.host).replace(PORT_SLOT, String(a.port));
  return (KIT_CMD_HEADER + body).replace(/\r?\n/g, "\r\n");
}

/** 모든 Windows 계정에서 보이는 바탕화면. 관리자 창은 다른 계정일 수 있어 그 계정의 바탕화면을 쓰지 않는다. */
export function defaultKitDir(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, cwd: string): string {
  return platform === "win32" ? path.win32.join(env.PUBLIC?.trim() || "C:\\Users\\Public", "Desktop") : cwd;
}

/** 준비 파일을 쓴다. 예전에 만든 준비 파일은 새로 쓰고, 이름만 같은 다른 파일은 덮어쓰지 않는다. */
export function writeStaffKit(dir: string, url: string): string {
  const text = renderStaffKit(url);
  const file = path.join(dir, KIT_FILE);
  fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(file) && !fs.readFileSync(file, "utf8").includes(KIT_MARKER)) {
    throw new Error(`같은 이름의 다른 파일이 있어 덮어쓰지 않았어요: ${file}`);
  }
  fs.writeFileSync(file, text, "utf8");
  return file;
}
