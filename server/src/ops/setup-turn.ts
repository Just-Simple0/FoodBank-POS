import fs from "node:fs";
import { UV_FS_O_EXLOCK } from "../update-lock.js";

/** 설치 폴더(관리자만 쓸 수 있다)에 두는 차례 표시. 지우지 않는다: 지우면 옆에서 막 잡은 것까지 사라질 수 있다. 프로그램을 지울 때 함께 지운다(pos.iss). */
export const TURN_FILE = "setup.lock";

/**
 * 처음 설정과 서비스 등록은 한 번에 하나만 한다. 마법사가 대답 없는 도우미를 끝난 것으로 보고 다시 띄우거나,
 * 안내한 명령을 창에서 해도, 먼저 하던 것이 정말 끝난 뒤에만 시작하게 한다.
 * 잡으면 놓는 함수를, 다른 것이 하는 중이면 null을 돌려준다.
 * - Windows: 나눠 쓰기 없이 열어 둔다. 프로세스가 어떻게 끝나든 OS가 닫으므로 남는 잠금이 없다.
 * - 다른 OS(개발·시험용): wx로 만들고 놓을 때 지운다.
 */
export function takeSetupTurn(file: string, platform: NodeJS.Platform = process.platform): (() => void) | null {
  const win = platform === "win32";
  let fd: number;
  try {
    fd = win ? fs.openSync(file, fs.constants.O_RDWR | fs.constants.O_CREAT | UV_FS_O_EXLOCK) : fs.openSync(file, "wx");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === (win ? "EBUSY" : "EEXIST")) return null;
    throw e;
  }
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    fs.closeSync(fd);
    if (!win) fs.rmSync(file, { force: true });
  };
}

/** 창에서 하는 명령도 마법사가 하던 일과 겹치지 않게 한다. */
export async function runInTurn(take: () => (() => void) | null, err: (m: string) => void, work: () => Promise<number>): Promise<number> {
  let release: (() => void) | null;
  try {
    release = take();
  } catch (e) {
    // 겹치지 않는지 알 수 없으면 아무것도 바꾸지 않는다.
    const code = (e as NodeJS.ErrnoException).code;
    err(
      code === "EPERM" || code === "EACCES"
        ? "관리자 권한이 필요해요. 시작 메뉴에서 PowerShell을 오른쪽 클릭 → 관리자 권한으로 실행한 뒤 다시 하세요. 아무것도 바꾸지 않았어요."
        : `다른 설치 작업이 하는 중인지 확인하지 못해 시작하지 않았어요: ${(e as Error).message}`,
    );
    return 1;
  }
  if (!release) {
    err("다른 설치 작업이 아직 끝나지 않았어요. 설치 화면이 열려 있으면 끝날 때까지 기다리고, 10분이 넘으면 PC를 다시 시작한 뒤 다시 하세요.");
    return 1;
  }
  try {
    return await work();
  } finally {
    release();
  }
}
