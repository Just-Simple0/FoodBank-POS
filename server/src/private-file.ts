import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * 백업을 풀 때 평문이 남과 나눠 쓰는 폴더에 노출되지 않게 하는 도구.
 *
 * Windows는 파일 mode를 보지 않고, 새 파일은 만들 때 부모 폴더의 권한을 물려받는다. 파일을 만든 뒤 권한을 바꾸면
 * 그사이 남이 연 핸들은 회수되지 않으므로, 먼저 본인만 쓸 수 있는 빈 폴더를 만들고(만든 직후 물려받은 권한을 끊음)
 * 그 안에서 파일을 만든다. 그러면 파일은 처음부터 본인 권한만 물려받는다.
 */

/** 부모 폴더 안에 본인만 쓰는 임시 폴더를 만든다. 그렇게 못 하면 폴더를 지우고 PrivateFileError. */
export function createPrivateDir(parent: string): string {
  // mkdtemp는 POSIX에서 0700으로 만든다.
  const dir = fs.mkdtempSync(path.join(parent, ".pos-decrypt-"));
  if (process.platform !== "win32") return dir;
  try {
    // 물려받은 권한을 끊고, 안에 생길 파일·폴더가 지금 사용자 권한만 물려받게 한다.
    // (새로 만든 폴더에 남는 것은 물려받은 것을 끊은 뒤의 기본 권한, 곧 SYSTEM·Administrators·본인뿐이고 그것은 안으로 물려주지 않는다.)
    icacls(dir, "/inheritance:r", "/grant:r", `*${currentUserSid()}:(OI)(CI)F`);
    return dir;
  } catch {
    fs.rmSync(dir, { recursive: true, force: true });
    throw new PrivateFileError("이 폴더에서는 파일을 본인만 읽게 막을 수 없어 풀지 않았어요. 본인 폴더(예: 문서)를 골라 다시 하세요.");
  }
}

/** 개인 폴더 안의 다 쓴 파일이, 다른 폴더로 이름을 붙인 뒤에도 그 폴더 권한을 물려받지 않게 지금 권한을 고정한다. */
export function sealPrivateFile(file: string) {
  if (process.platform !== "win32") return;
  try {
    icacls(file, "/inheritance:d");
  } catch {
    throw new PrivateFileError("푼 파일의 권한을 고정하지 못해 풀지 않았어요. 본인 폴더(예: 문서)를 골라 다시 하세요.");
  }
}

function icacls(...args: string[]) {
  execFileSync("icacls", args, { stdio: "ignore", windowsHide: true });
}

function currentUserSid(): string {
  // "컴퓨터\사용자","S-1-5-21-..." 꼴.
  const out = execFileSync("whoami", ["/user", "/fo", "csv", "/nh"], { encoding: "utf8", windowsHide: true });
  const sid = /S-1-[0-9-]+/.exec(out)?.[0];
  if (!sid) throw new Error("no sid");
  return sid;
}

/**
 * 임시 파일에 최종 이름을 붙인다. 이미 있는 파일은 절대 덮어쓰지 않는다.
 * 하드 링크로만 붙이고(있으면 EEXIST), 링크를 걸 수 없는 디스크에서는 확인 뒤 이름 바꾸기가 원자적이지 않으므로 하지 않고 실패한다.
 */
export function publishNoOverwrite(tmp: string, out: string) {
  try {
    fs.linkSync(tmp, out);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EEXIST") throw err;
    if (code === "EPERM" || code === "ENOTSUP" || code === "EXDEV" || code === "EINVAL" || code === "ENOSYS") {
      throw new PrivateFileError("이 디스크에서는 이미 있는 파일을 지키며 이름을 붙일 수 없어 풀지 않았어요. 서버 PC 안의 폴더(NTFS)를 골라 다시 하세요.");
    }
    throw err;
  }
  fs.rmSync(tmp, { force: true });
}

export class PrivateFileError extends Error {}
