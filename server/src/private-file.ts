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

/** 부모 폴더 안에 본인만 쓰는 임시 폴더를 만든다. 그렇게 못 하거나 확인할 수 없으면 폴더를 지우고 PrivateFileError. */
export function createPrivateDir(parent: string): string {
  // mkdtemp는 POSIX에서 0700으로 만든다.
  const dir = fs.mkdtempSync(path.join(parent, ".pos-decrypt-"));
  if (process.platform !== "win32") return dir;
  try {
    // 물려받은 권한을 모두 끊고, 지금 사용자 하나에게만 안으로 물려주는 권한을 준 뒤, 정말 그 하나만 남았는지 다시 읽어 확인한다.
    powershell(OWNER_ONLY_DIR, dir);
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
    powershell(SEAL_FILE, file);
  } catch {
    throw new PrivateFileError("푼 파일의 권한을 고정하지 못해 풀지 않았어요. 본인 폴더(예: 문서)를 골라 다시 하세요.");
  }
}

/** 지금 사용자 SID와 그 사용자에게만 준 규칙인지 확인하는 부분(두 스크립트가 같이 쓴다). */
const CHECK_ONLY_ME = `
$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$check = Get-Acl -LiteralPath $env:POS_TARGET
$rules = @($check.Access)
if (-not $check.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].AccessControlType -ne 'Allow' -or
    $rules[0].IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]) -ne $me) { exit 3 }
`;

const OWNER_ONLY_DIR = `
$ErrorActionPreference = 'Stop'
$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = Get-Acl -LiteralPath $env:POS_TARGET
$acl.SetAccessRuleProtection($true, $false)
foreach ($r in @($acl.Access)) { [void]$acl.RemoveAccessRuleSpecific($r) }
$acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($me, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')))
Set-Acl -LiteralPath $env:POS_TARGET -AclObject $acl
${CHECK_ONLY_ME}`;

const SEAL_FILE = `
$ErrorActionPreference = 'Stop'
$acl = Get-Acl -LiteralPath $env:POS_TARGET
$acl.SetAccessRuleProtection($true, $true)
Set-Acl -LiteralPath $env:POS_TARGET -AclObject $acl
${CHECK_ONLY_ME}`;

function powershell(script: string, target: string) {
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], {
    stdio: "ignore",
    windowsHide: true,
    env: { ...process.env, POS_TARGET: target },
  });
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
