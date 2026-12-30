// 릴리스 설명 만들기. CHANGELOG.md에서 이번 버전(server/package.json)의 글을 그대로 꺼내고 설치 안내를 붙인다.
//
//   node tools/release/notes.mjs > notes.md
//
// 그 버전의 글이 없으면 실패한다. 앱의 「바뀐 점」도 같은 파일을 읽는다(server/src/changelog.ts).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const INSTALL = "설치·업데이트 방법은 docs/install.md를 보세요. 공개하면 .exe로 설치한 PC의 책임자 화면에 새 버전 안내가 떠요.";

/** `## <버전>` 아래의 글 그대로. 없거나 적은 것이 없으면 예외. */
export function releaseNotes(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const from = lines.findIndex((l) => l.trim() === `## ${version}`);
  if (from < 0) throw new Error(`CHANGELOG.md에 ${version}의 글이 없어요. 「## ${version}」 아래에 바뀐 점을 적으세요.`);
  const rest = lines.slice(from + 1);
  const to = rest.findIndex((l) => /^##\s/.test(l));
  const text = (to < 0 ? rest : rest.slice(0, to)).join("\n").trim();
  if (!/^- \S/m.test(text)) throw new Error(`CHANGELOG.md의 ${version}에 적은 것이 없어요.`);
  return `${text}\n\n${INSTALL}\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { version } = JSON.parse(fs.readFileSync(path.join(root, "server", "package.json"), "utf8"));
  try {
    process.stdout.write(releaseNotes(fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8"), version));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
