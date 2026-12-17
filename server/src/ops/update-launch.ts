import fs from "node:fs";
import path from "node:path";
import { acquireUpdateLock } from "../update-lock.js";
import { readStatus, writeStatus } from "../update-status.js";
import { powershell, type Runner } from "./system.js";
import type { UpdateStatus } from "./update.js";

/**
 * 관리직 화면에서 누른 업데이트를 앱과 떨어진 작업으로 띄운다.
 * 업데이트는 앱 서비스를 멈추므로(WinSW가 앱이 띄운 프로그램까지 끈다) 앱의 자식 프로그램으로 돌릴 수 없다.
 * 그래서 Windows 작업 스케줄러에 SYSTEM 작업을 등록해 바로 시작한다. 앱 서비스도 SYSTEM으로 돌므로 등록할 수 있다.
 * 작업은 정해진 명령(pos update --yes --from-screen)만 돈다. 경로는 환경 변수로 넘겨 스크립트에 끼워 넣지 않는다.
 */

export const UPDATE_TASK = "FoodBankPOS-Update";

export const LAUNCH_UPDATE_TASK = `
$ErrorActionPreference = 'Stop'
$arg = '"' + $env:POS_CLI + '" update --yes --from-screen'
$action = New-ScheduledTaskAction -Execute $env:POS_NODE -Argument $arg -WorkingDirectory $env:POS_WORKDIR
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 2)
Register-ScheduledTask -TaskName $env:POS_TASK -Action $action -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $env:POS_TASK
`;

export interface LaunchPaths {
  node: string;
  cli: string;
  workdir: string;
}

/** 작업을 등록하고 시작한다. 실패하면 예외(이유 한 줄). */
export async function launchUpdateTask(run: Runner, p: LaunchPaths): Promise<void> {
  const r = await powershell(run, LAUNCH_UPDATE_TASK, { POS_NODE: p.node, POS_CLI: p.cli, POS_WORKDIR: p.workdir, POS_TASK: UPDATE_TASK });
  if (r.code !== 0) {
    const line = (r.stderr || r.stdout).trim().split(/\r?\n/)[0] ?? "";
    throw new Error(`업데이트 작업을 띄우지 못했어요${line ? `: ${line.slice(0, 200)}` : ""}`);
  }
}

/**
 * 업데이트하는 동안 쓰는 Node 사본(<설치 폴더>\updates, 관리자만 고칠 수 있는 곳).
 * 설치 파일이 설치 폴더의 node\node.exe를 바꿀 수 있게, 업데이트하는 프로세스는 이 사본으로 돈다.
 * 터미널에서는 pos.cmd가 복사해 띄우고, 화면에서는 앱이 복사한 뒤 작업으로 띄운다.
 */
export const RUNNER_NODE = "node-runner.exe";

export function copyRunnerNode(node: string, updatesDir: string): string {
  fs.mkdirSync(updatesDir, { recursive: true });
  const target = path.join(updatesDir, RUNNER_NODE);
  fs.copyFileSync(node, target);
  return target;
}

/** 두 경로가 같은 파일인지(Windows는 대소문자 구분 없이). */
export function samePath(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
  const norm = (p: string) => (platform === "win32" ? path.win32.resolve(p).toLowerCase() : path.resolve(p));
  return norm(a) === norm(b);
}

/** 화면에서 띄운 업데이트의 기록 파일 이름(시각이 들어가 겹치지 않는다). */
export function updateLogName(now: Date): string {
  return `update-${now.toISOString().replace(/[:.]/g, "-")}.log`;
}

/** 화면이 남긴 queued 기록이 그대로면(이 작업이 넘겨받지 못함) 화면 잠금을 넘겨받아 놓고 실패로 기록한다. */
export function finishQueued(updatesDir: string, queued: UpdateStatus, now: () => Date = () => new Date()): void {
  const cur = readStatus(updatesDir);
  if (cur?.state !== "queued" || cur.startedAt !== queued.startedAt) return;
  const lock = acquireUpdateLock(updatesDir, "cli", { adopt: true });
  if (!lock.ok) return; // 다른 업데이트가 잡고 있으면 그쪽 기록을 덮지 않는다.
  try {
    writeStatus(updatesDir, {
      ...queued,
      state: "done",
      finishedAt: now().toISOString(),
      ok: false,
      message: "업데이트 작업이 시작 단계에서 멈췄어요. logs 폴더의 update-*.log를 확인하세요.",
    });
  } finally {
    lock.release();
  }
}

/**
 * 화면에서 띄운 업데이트 작업 전체를 감싼다. 시작할 때 queued 기록을 먼저 확보해 두고, body가 어디서 끝나든(예외 포함)
 * 그 기록이 그대로면 finishQueued로 실패를 남기고 화면 잠금을 놓는다. body의 결과·예외는 그대로 돌려준다.
 */
export async function withQueuedCleanup<T>(updatesDir: string, body: () => Promise<T>, now: () => Date = () => new Date()): Promise<T> {
  let queued: UpdateStatus | null = null;
  try {
    const q = readStatus(updatesDir);
    if (q?.state === "queued") queued = q;
  } catch {
    // 읽지 못하면 정리할 것도 없다.
  }
  try {
    return await body();
  } finally {
    if (queued) {
      try {
        finishQueued(updatesDir, queued, now);
      } catch {
        // 정리하지 못해도 2시간 뒤에는 끝난 것으로 본다.
      }
    }
  }
}

/** 터미널 pos update의 Node 사본 폴더(pos.cmd가 실행마다 updates\run-<난수>에 만든다). */
const RUN_DIR = /^run-\d+$/;
/** 이보다 오래된 사본 폴더만 치운다(막 복사를 마치고 띄우려는 다른 pos update의 폴더를 건드리지 않게). */
export const RUN_DIR_KEEP_MS = 60 * 60_000;

/** 지난 사본 폴더를 치운다. 지금 쓰는 폴더와 돌고 있는 사본(Windows가 지우지 못하게 막음)은 남는다. 지운 개수. */
export function pruneRunnerDirs(updatesDir: string, keep: string, now: Date = new Date()): number {
  let n = 0;
  let names: string[];
  try {
    names = fs.readdirSync(updatesDir);
  } catch {
    return 0;
  }
  for (const name of names) {
    if (!RUN_DIR.test(name)) continue;
    const dir = path.join(updatesDir, name);
    if (samePath(dir, keep)) continue;
    try {
      const st = fs.lstatSync(dir);
      if (!st.isDirectory() || now.getTime() - st.mtimeMs < RUN_DIR_KEEP_MS) continue;
      fs.rmSync(dir, { recursive: true });
      n++;
    } catch {
      // 돌고 있는 사본이거나 이미 없음: 다음에 다시 본다.
    }
  }
  return n;
}
