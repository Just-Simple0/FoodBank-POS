// 릴리스 노트 만들기. docs/releases/<버전>.md에 적은 글에 업데이트와 설치 방법을 붙인다.
//
//   node tools/release/notes.mjs > notes.md
//
// 그 버전의 릴리스 노트나 CHANGELOG.md의 글이 없으면 실패한다.
// CHANGELOG.md는 앱의 「바뀐 점」이 읽는 글이라(server/src/changelog.ts) 여기서는 있는지만 본다.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const REPO = "https://github.com/Just-Simple0/FoodBank-POS";
const TEMPLATE = fs.readFileSync(path.join(root, "docs", "releases", "template.md"), "utf8");
const GROUPS = ["✨ 새로 생겼어요", "👍 더 편해졌어요", "🛡 실수를 막아 줘요", "🔧 고쳤어요"];

const howTo = (version) => `## 업데이트 방법

책임자로 들어가 **관리 → 알림 → 프로그램 버전**에서 **지금 확인**을 누르세요. 업데이트하기 전에 자동으로 백업해요.

다른 PC에 적다 만 것이 있으면 **저장부터 하고** 새로 고침을 눌러 주세요.

처음 설치한다면 아래 \`FoodBankPOS-Setup-${version}.exe\`를 받으세요. 자세한 방법은 [설치 안내](${REPO}/blob/v${version}/docs/install.md)에 있어요.
`;

/** CHANGELOG.md에 `## <버전>`과 적은 것이 있는지. 없으면 앱에 「바뀐 점」이 뜨지 않는다. */
export function checkChangelog(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const from = lines.findIndex((l) => l.trim() === `## ${version}`);
  if (from < 0) throw new Error(`CHANGELOG.md에 ${version}의 글이 없어요. 「## ${version}」 아래에 바뀐 점을 적으세요.`);
  const rest = lines.slice(from + 1);
  const to = rest.findIndex((l) => /^##\s/.test(l));
  if (!(to < 0 ? rest : rest.slice(0, to)).some((l) => /^- \S/.test(l))) throw new Error(`CHANGELOG.md의 ${version}에 적은 것이 없어요.`);
}

/** 적은 글(없으면 undefined)에 업데이트와 설치 방법을 붙인 릴리스 노트. 모양이 맞지 않으면 예외. */
export function releaseNotes(text, version) {
  const file = `docs/releases/${version}.md`;
  const fail = (why) => {
    throw new Error(`${file}: ${why} docs/releases/template.md를 베껴 쓰세요.`);
  };
  if (!text?.trim()) fail("릴리스 노트가 없거나 비어 있어요.");
  const body = text.replace(/\r\n?/g, "\n").trim();
  const [head, ...groups] = body.split(/^## /m);
  const [title, ...summary] = head.trim().split("\n");
  if (title.trim() !== `# FoodBank POS ${version}`) fail(`첫 줄이 「# FoodBank POS ${version}」이 아니에요.`);
  if (!summary.join("").trim()) fail("제목 아래에 한 줄 요약이 없어요.");
  if (!groups.length) fail("바뀐 것을 적은 묶음이 없어요.");
  for (const g of groups) {
    const [name, ...items] = g.split("\n");
    // 방패 그림 글자는 뒤에 보이지 않는 글자(U+FE0F)가 붙기도 한다.
    if (!GROUPS.includes(name.replace(/\uFE0F/g, "").trim())) fail(`「${name.trim()}」은 정해 둔 묶음이 아니에요.`);
    if (!items.some((l) => /^- \S/.test(l))) fail(`「${name.trim()}」에 적은 것이 없어요. 빼거나 채우세요.`);
  }
  // 본보기의 요약이나 줄을 고치지 않고 남겼거나, 이슈 번호 자리를 채우지 않은 것.
  const sample = new Set(TEMPLATE.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")));
  const left = body.split("\n").find((l) => sample.has(l.trim()) || /#번호|^- \*\*이름\*\*/.test(l));
  if (left) fail(`본보기의 글이 남아 있어요(${left.trim()}).`);
  return `${body}\n\n${howTo(version)}`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { version } = JSON.parse(fs.readFileSync(path.join(root, "server", "package.json"), "utf8"));
  const file = path.join(root, "docs", "releases", `${version}.md`);
  try {
    checkChangelog(fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8"), version);
    process.stdout.write(releaseNotes(fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined, version));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
