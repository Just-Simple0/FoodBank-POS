import { execFileSync } from "node:child_process";
import fs from "node:fs";

/**
 * 본인만 읽고 쓸 수 있는 새 파일을 만든다(이미 있으면 EEXIST). 열린 파일 번호를 돌려준다.
 * Windows는 mode를 보지 않고 부모 폴더의 접근 권한을 물려받으므로, 물려받기를 끊고 지금 사용자에게만 권한을 준다.
 * 그렇게 못 하면 파일을 지우고 PrivateFileError를 던진다(공유 폴더에 평문이 남지 않게).
 */
export function createPrivateFile(file: string): number {
  const fd = fs.openSync(file, "wx", 0o600);
  if (process.platform !== "win32") return fd;
  try {
    const sid = currentUserSid();
    execFileSync("icacls", [file, "/inheritance:r", "/grant:r", `*${sid}:F`], { stdio: "ignore", windowsHide: true });
    return fd;
  } catch {
    fs.closeSync(fd);
    fs.rmSync(file, { force: true });
    throw new PrivateFileError("이 폴더에서는 파일을 본인만 읽게 막을 수 없어 풀지 않았어요. 본인 폴더(예: 문서)를 골라 다시 하세요.");
  }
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
