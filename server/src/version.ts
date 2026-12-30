import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseChangelog, type Note } from "./changelog.js";

const here = path.dirname(fileURLToPath(import.meta.url));

/** server/package.json의 버전. */
export function appVersion(): string {
  try {
    const v = (JSON.parse(fs.readFileSync(path.resolve(here, "..", "package.json"), "utf8")) as { version?: unknown }).version;
    return typeof v === "string" ? v : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

/** 앱에 함께 넣은 설명서 PDF의 폴더. 저장소와 설치 폴더의 app에서 자리가 같다. */
export const manualDir = path.resolve(here, "..", "..", "docs", "manual");

/** 앱에 함께 넣은 「바뀐 점」(저장소와 설치 폴더의 app에서 모두 server 옆에 있다). 없으면 빈 목록이고, 앱은 그대로 돈다. */
export function appNotes(): Note[] {
  try {
    return parseChangelog(fs.readFileSync(path.resolve(here, "..", "..", "CHANGELOG.md"), "utf8"));
  } catch {
    return [];
  }
}
