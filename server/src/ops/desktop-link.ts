import fs from "node:fs";
import path from "node:path";
import { parseKitAddress } from "./staff-kit.js";

/** 바탕화면의 앱 바로가기. 사무실 PC 준비 파일이 만드는 것과 이름이 같다. */
export const LINK_FILE = "FoodBank POS.url";
/** 우리가 만든 파일이라는 표시. Windows는 모르는 칸을 그냥 지나친다. */
const LINK_MARK = "[FoodBankPOS]";

export function renderAppLink(url: string): string {
  if (!parseKitAddress(url)) throw new Error("앱 주소가 올바르지 않아요.");
  return `[InternetShortcut]\r\nURL=${url}\r\n${LINK_MARK}\r\nShortcut=1\r\n`;
}

/** 우리가 만든 바로가기인지: 표시가 있거나, 사무실 PC 준비 파일이 만든 모양(*.ts.net 주소 한 줄뿐). */
function isOurs(text: string): boolean {
  if (text.includes(LINK_MARK)) return true;
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines.length === 2 && lines[0] === "[InternetShortcut]" && lines[1]!.startsWith("URL=") && parseKitAddress(lines[1]!.slice(4)) !== null;
}

/** 바로가기를 쓴다. 이름만 같은 다른 파일은 덮어쓰지 않고 던진다. */
export function writeAppLink(dir: string, url: string): string {
  const text = renderAppLink(url);
  const file = path.join(dir, LINK_FILE);
  fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(file) && !isOurs(fs.readFileSync(file, "utf8"))) throw new Error(`같은 이름의 다른 파일이 있어 덮어쓰지 않았어요: ${file}`);
  fs.writeFileSync(file, text, "utf8");
  return file;
}
