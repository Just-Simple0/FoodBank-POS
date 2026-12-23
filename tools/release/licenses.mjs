// 묶음에 들어가는 npm 패키지의 라이선스 전문을 한 파일로 모은다(app\licenses\npm.txt).
// 화면은 여러 패키지를 한 덩어리로 줄여 넣어 라이선스 파일이 남지 않으므로, 화면과 서버 것을 함께 적는다.

import fs from "node:fs";
import path from "node:path";

const LICENSE_FILE = /^(licen[sc]e|copying|notice)([.-].*)?$/i;

/** README의 License 제목부터 다음 제목 앞까지. 저작권 줄이 있을 때만 전문으로 본다. */
export function licenseFromReadme(text) {
  const lines = text.split(/\r?\n/);
  const from = lines.findIndex((l) => /^#+\s*licen[sc]e\s*$/i.test(l));
  if (from < 0) return null;
  const rest = lines.slice(from + 1);
  const to = rest.findIndex((l) => /^#+\s/.test(l));
  const body = rest.slice(0, to < 0 ? undefined : to).join("\n").trim();
  return /copyright/i.test(body) && /permission/i.test(body) ? body : null;
}

/** 패키지 폴더 하나의 이름·버전·라이선스와 전문. 전문이 없으면 text가 null. */
export function readLicense(dir) {
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  const names = fs.readdirSync(dir).sort();
  const texts = names
    .filter((n) => LICENSE_FILE.test(n) && fs.statSync(path.join(dir, n)).isFile())
    .map((n) => fs.readFileSync(path.join(dir, n), "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").trim())
    .filter(Boolean);
  let text = texts.length ? texts.join("\n\n") : null;
  if (!text) {
    const readme = names.find((n) => /^readme(\.md|\.markdown|\.txt)?$/i.test(n));
    if (readme) text = licenseFromReadme(fs.readFileSync(path.join(dir, readme), "utf8"));
  }
  return { name: pkg.name, version: pkg.version, license: typeof pkg.license === "string" ? pkg.license : null, text };
}

/** 같은 전문은 한 번만 쓰고 패키지 이름을 모아 적는다. 전문이 없는 패키지가 있으면 멈춘다. */
export function npmLicensesText(packages) {
  const seen = new Map();
  for (const p of packages) seen.set(`${p.name}@${p.version}`, p);
  const all = [...seen.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, p]) => p);
  const missing = all.filter((p) => !p.text || !p.license).map((p) => `${p.name}@${p.version}`);
  if (missing.length) throw new Error(`라이선스를 찾지 못한 패키지: ${missing.join(", ")}`);
  const groups = new Map();
  for (const p of all) {
    if (!groups.has(p.text)) groups.set(p.text, []);
    groups.get(p.text).push(p);
  }
  const rule = "=".repeat(72);
  const out = ["FoodBank POS에 들어 있는 오픈소스 패키지와 라이선스", "", `패키지 ${all.length}개. 같은 라이선스 전문은 한 번만 적었습니다.`, ""];
  for (const [text, list] of groups) out.push(rule, ...list.map((p) => `${p.name} ${p.version} (${p.license})`), rule, "", text, "");
  return out.join("\n");
}
