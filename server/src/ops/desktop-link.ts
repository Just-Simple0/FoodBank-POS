import fs from "node:fs";
import path from "node:path";

/** 바탕화면의 앱 바로가기. 메인 PC에서만 열리는 주소(http://127.0.0.1:<포트>/)를 연다. */
export const LINK_FILE = "FoodBank POS.url";
/** 우리가 만든 파일이라는 표시. Windows는 모르는 칸을 그냥 지나친다. */
const LINK_MARK = "[FoodBankPOS]";
/** 설치 폴더 맨 위에 설치 파일이 두는 아이콘. */
const ICON_FILE = "foodbank-pos.ico";

/** 모든 Windows 계정에서 보이는 바탕화면. Windows가 아니면 지금 폴더. */
export function publicDesktop(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, cwd: string): string {
  if (platform !== "win32") return cwd;
  return path.win32.join(env.PUBLIC?.trim() || "C:\\Users\\Public", "Desktop");
}

function renderAppLink(url: string, icon: string | null): string {
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/$/.test(url)) throw new Error("앱 주소가 올바르지 않아요.");
  return ["[InternetShortcut]", `URL=${url}`, ...(icon ? [`IconFile=${icon}`, "IconIndex=0"] : []), LINK_MARK, "Shortcut=1", ""].join("\r\n");
}

/** 우리가 만든 바로가기인지: 표시가 있거나, 예전 버전이 만든 모양(*.ts.net 주소 한 줄뿐). */
function isOurs(text: string): boolean {
  if (text.includes(LINK_MARK)) return true;
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines.length === 2 && lines[0] === "[InternetShortcut]" && /^URL=https:\/\/[a-z0-9.-]+\.ts\.net(:\d+)?\/$/i.test(lines[1]!);
}

/** 업데이트할 때: 우리가 만든 바로가기가 있으면 지금 주소로 고친다. 없거나(지웠거나) 남의 것이면 그대로 둔다. */
export function refreshAppLink(dir: string, url: string, installRoot: string | null): boolean {
  const file = path.join(dir, LINK_FILE);
  if (!fs.existsSync(file) || !isOurs(fs.readFileSync(file, "utf8"))) return false;
  writeAppLink(dir, url, installRoot);
  return true;
}

/** 바로가기를 쓴다. 이름만 같은 다른 파일은 덮어쓰지 않고 던진다. installRoot에 아이콘이 있으면 그것을 쓴다. */
export function writeAppLink(dir: string, url: string, installRoot: string | null = null): string {
  const icon = installRoot ? path.join(installRoot, ICON_FILE) : null;
  // Windows가 이 파일을 시스템 코드 페이지로 읽으므로 영문·숫자 경로의 아이콘만 적는다.
  const text = renderAppLink(url, icon && fs.existsSync(icon) && /^[\x20-\x7e]+$/.test(icon) ? icon : null);
  const file = path.join(dir, LINK_FILE);
  fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(file) && !isOurs(fs.readFileSync(file, "utf8"))) throw new Error(`같은 이름의 다른 파일이 있어 덮어쓰지 않았어요: ${file}`);
  fs.writeFileSync(file, text, "utf8");
  return file;
}
