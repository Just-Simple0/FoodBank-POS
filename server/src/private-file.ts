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
  } catch (cause) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw new PrivateFileError("이 폴더에서는 파일을 본인만 읽게 막을 수 없어 풀지 않았어요. 본인 폴더(예: 문서)를 골라 다시 하세요.", { cause });
  }
}

/** 개인 폴더 안의 다 쓴 파일이, 다른 폴더로 이름을 붙인 뒤에도 그 폴더 권한을 물려받지 않게 지금 권한을 고정한다. */
export function sealPrivateFile(file: string) {
  if (process.platform !== "win32") return;
  try {
    powershell(SEAL_FILE, file);
  } catch (cause) {
    throw new PrivateFileError("푼 파일의 권한을 고정하지 못해 풀지 않았어요. 본인 폴더(예: 문서)를 골라 다시 하세요.", { cause });
  }
}

// 권한(DACL)만 읽고 쓴다. 소유자까지 다시 쓰면 관리자 계정에서 실패할 수 있고, 환경에 따라 모듈을 못 읽을 수 있어 Get-Acl·Set-Acl은 쓰지 않는다.
const PS_COMMON = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
# Exit code per stage (2 read, 3 write, 4 check); the reason keeps only the exception type and message, without the path.
function Fail($stage, $code, $err) {
  $msg = if ($err -is [System.Management.Automation.ErrorRecord]) { $err.Exception.GetType().Name + ': ' + $err.Exception.Message } else { [string]$err }
  [Console]::Error.WriteLine('stage=' + $stage + ' ' + $msg.Replace($env:POS_TARGET, '<path>'))
  exit $code
}
$p = $env:POS_TARGET
$isDir = [System.IO.Directory]::Exists($p)
$access = [System.Security.AccessControl.AccessControlSections]::Access
function Read-Acl { if ($isDir) { [System.IO.Directory]::GetAccessControl($p, $access) } else { [System.IO.File]::GetAccessControl($p, $access) } }
function Write-Acl($a) { if ($isDir) { [System.IO.Directory]::SetAccessControl($p, $a) } else { [System.IO.File]::SetAccessControl($p, $a) } }
$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
`;

/** 물려받지 않는 규칙 하나, 지금 사용자에게만 허용인지 다시 읽어 확인한다. */
const PS_CHECK = `
try { $check = Read-Acl } catch { Fail 'check' 4 $_ }
$rules = @($check.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))
if (-not $check.AreAccessRulesProtected) { Fail 'check' 4 'inheritance still on' }
if ($rules.Count -ne 1) { Fail 'check' 4 ('expected 1 rule, found ' + $rules.Count) }
if ($rules[0].AccessControlType -ne 'Allow' -or $rules[0].IdentityReference.Value -ne $me.Value) { Fail 'check' 4 'rule is not for the current user' }
`;

const OWNER_ONLY_DIR = `${PS_COMMON}
try { $acl = Read-Acl } catch { Fail 'read' 2 $_ }
try {
  $acl.SetAccessRuleProtection($true, $false)
  foreach ($r in @($acl.GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier]))) { [void]$acl.RemoveAccessRuleSpecific($r) }
  $acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($me, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
  Write-Acl $acl
} catch { Fail 'write' 3 $_ }
${PS_CHECK}`;

const SEAL_FILE = `${PS_COMMON}
try { $acl = Read-Acl } catch { Fail 'read' 2 $_ }
try {
  $acl.SetAccessRuleProtection($true, $true)
  Write-Acl $acl
} catch { Fail 'write' 3 $_ }
${PS_CHECK}`;

/** PowerShell에 넘길 환경. Windows는 이름의 대소문자를 가리지 않으므로 PSModulePath를 어떤 표기든 뺀다. */
export function psEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== "psmodulepath"));
}

/** 실패하면 어느 단계(read·write·check)에서 무슨 종료 코드로 멈췄는지를 담은 오류를 던진다. 파일 내용·암호는 담지 않는다. */
function powershell(script: string, target: string) {
  try {
    execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], {
      stdio: ["ignore", "ignore", "pipe"],
      encoding: "utf8",
      windowsHide: true,
      // PowerShell 7 쪽 모듈 경로가 섞이면 Windows PowerShell이 모듈을 못 읽으므로 기본값으로 둔다(.NET만 쓰지만 만일을 위해).
      env: { ...psEnv(), POS_TARGET: target },
    });
  } catch (err) {
    const e = err as { status?: number | null; stderr?: string; code?: string };
    const why = (e.stderr ?? "").split(/\r?\n/).find((l) => l.startsWith("stage=")) ?? (e.code ? `stage=start ${e.code}` : "stage=unknown");
    throw new Error(`${why} (종료 코드 ${e.status ?? "없음"})`);
  }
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
      throw new PrivateFileError("이 디스크에서는 이미 있는 파일을 지키며 이름을 붙일 수 없어 풀지 않았어요. 메인 PC 안의 폴더(NTFS)를 골라 다시 하세요.");
    }
    throw err;
  }
  fs.rmSync(tmp, { force: true });
}

export class PrivateFileError extends Error {
  /** 무엇이 실패했는지(단계·종료 코드). 화면에 함께 보여 원인을 찾게 한다. */
  get detail(): string | null {
    return this.cause instanceof Error ? this.cause.message : null;
  }
}
