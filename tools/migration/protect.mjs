// 내보내기 폴더를 새로 만들고 이 계정(Windows는 SYSTEM·Administrators도)만 열 수 있게 막는다.
// 고객 정보가 암호 없이 들어가므로, 막았는지 확인하지 못하면 방금 만든 빈 폴더를 지우고 멈춘다.
// Windows에서는 mkdir의 0700이 권한(ACL)을 바꾸지 않아, 물려받는 권한을 끊고 세 계정만 남긴다.
import { execFileSync } from "node:child_process";
import fs from "node:fs";

export const PROTECT_PS = `
$ErrorActionPreference = 'Stop'
$p = $env:EXPORT_TARGET
$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$sys = [System.Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$adm = [System.Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
$acl = [System.Security.AccessControl.DirectorySecurity]::new()
$acl.SetAccessRuleProtection($true, $false)
foreach ($id in @($me, $sys, $adm)) {
  $acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($id, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
}
[System.IO.Directory]::SetAccessControl($p, $acl)
$check = [System.IO.Directory]::GetAccessControl($p, [System.Security.AccessControl.AccessControlSections]::Access)
if (-not $check.AreAccessRulesProtected) { throw 'inheritance still on' }
foreach ($r in @($check.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))) {
  if ($r.AccessControlType -eq 'Allow' -and -not ($r.IdentityReference -eq $me -or $r.IdentityReference -eq $sys -or $r.IdentityReference -eq $adm)) {
    throw ('unexpected rule ' + $r.IdentityReference.Value)
  }
}
`;

/** PowerShell로 스크립트를 돌린다. 대상 폴더는 환경 변수로 넘기고(한글·공백 경로), 서비스 계정 키 경로는 넘기지 않는다. */
function runPowerShell(script, target) {
  const env = { ...process.env, EXPORT_TARGET: target };
  delete env.GOOGLE_APPLICATION_CREDENTIALS;
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], {
    env,
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
  });
}

/**
 * 아직 없는 폴더를 만들고 막는다. 이미 있는 폴더는 받지 않는다(그 폴더의 기존 권한을 믿을 수 없어서).
 * 실패하면 Error(사람이 읽을 문구)를 던진다.
 */
export function prepareOutDir(outDir, { platform = process.platform, powershell = runPowerShell } = {}) {
  try {
    fs.mkdirSync(outDir, { mode: 0o700 });
  } catch (e) {
    if (e.code === "EEXIST") throw new Error(`이미 있는 폴더예요: ${outDir}\n아직 없는 폴더 이름을 주세요. 도구가 만들고 이 계정만 열 수 있게 막아요.`);
    if (e.code === "ENOENT") throw new Error(`위 폴더가 없어요: ${outDir}\n위 폴더를 먼저 만드세요.`);
    throw new Error(`폴더를 만들 수 없어요(${e.code ?? "오류"}): ${outDir}`);
  }
  try {
    if (platform === "win32") {
      powershell(PROTECT_PS, outDir);
    } else {
      fs.chmodSync(outDir, 0o700);
      const st = fs.statSync(outDir);
      if ((st.mode & 0o077) !== 0) throw new Error("mode");
      if (typeof process.getuid === "function" && st.uid !== process.getuid()) throw new Error("owner");
    }
  } catch {
    fs.rmdirSync(outDir);
    throw new Error(`내보내기 폴더를 이 계정만 열 수 있게 막지 못해 멈췄어요(아무것도 읽지 않았어요): ${outDir}`);
  }
}
