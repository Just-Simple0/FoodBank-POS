// 예전 앱(Firestore) → 이 PC의 폴더(컬렉션마다 JSONL 파일과 manifest.json).
// - 읽기만 한다. Firestore에 아무것도 쓰거나 지우지 않는다.
// - 데이터는 --out 폴더에만 남는다. 다른 곳으로 보내지 않는다.
// - 순서와 주의는 docs/migration.md. 서비스 계정 키는 읽기 전용 역할로 만들고, 끝나면 키와 폴더를 지운다.
//
//   cd tools/migration && npm install
//   $env:GOOGLE_APPLICATION_CREDENTIALS="C:\안전한\폴더\key.json"   (PowerShell)
//   node export.mjs --count            문서 수만 센다(읽기 횟수 가늠)
//   node export.mjs --out <폴더>       내보내기(아직 없는 폴더: 도구가 만들고 이 계정만 열게 막음)

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { applicationDefault, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { COLLECTIONS, encode, SUBCOLLECTIONS, unknownCollections } from "./encode.mjs";
import { prepareOutDir } from "./protect.mjs";

const PAGE = 500;
const { values } = parseArgs({ options: { count: { type: "boolean" }, out: { type: "string" } } });

if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) {
  console.error("GOOGLE_APPLICATION_CREDENTIALS(서비스 계정 키 파일 경로)를 정하세요.");
  process.exit(2);
}
if (!values.count && !values.out) {
  console.error("사용법: node export.mjs --count | --out <폴더>");
  process.exit(2);
}

initializeApp({ credential: applicationDefault() });
const db = getFirestore();

async function dump(query, file, extra = () => ({}), keep = () => true) {
  const out = fs.createWriteStream(file, { flags: "wx", mode: 0o600 });
  let last = null;
  let n = 0;
  for (;;) {
    let q = query.orderBy("__name__").limit(PAGE);
    if (last) q = q.startAfter(last);
    const snap = await q.get();
    if (snap.empty) break;
    for (const d of snap.docs) {
      if (!keep(d)) continue;
      if (!out.write(JSON.stringify({ ...encode(d.data()), ...extra(d), _id: d.id, _path: d.ref.path }) + "\n")) {
        await new Promise((r) => out.once("drain", r));
      }
      n++;
    }
    last = snap.docs[snap.docs.length - 1];
    process.stdout.write(`\r  ${path.basename(file)}: ${n}`);
  }
  await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
  process.stdout.write("\n");
  return n;
}

async function main() {
  const unknown = unknownCollections((await db.listCollections()).map((c) => c.id));
  if (values.count) {
    console.log("문서 수만 셉니다(내용은 읽지 않음).");
    let total = 0;
    for (const c of COLLECTIONS) {
      const n = (await db.collection(c).count().get()).data().count;
      total += n;
      console.log(`  ${c}: ${n}`);
    }
    for (const s of SUBCOLLECTIONS) {
      const n = (await db.collectionGroup(s.name).count().get()).data().count;
      total += n;
      console.log(`  ${s.parent}/*/${s.name}: ${n} (다른 곳의 ${s.name} 하위 컬렉션이 있으면 그것도 셈)`);
    }
    console.log(`합계: ${total} (내보내기 때 대략 이만큼 읽습니다)`);
    if (unknown.length) console.log(`이 도구가 모르는 컬렉션(내보내지 않음): ${unknown.join(", ")}`);
    return;
  }

  const outDir = path.resolve(values.out);
  try {
    prepareOutDir(outDir);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
  // manifest.json은 모든 파일을 다 쓴 뒤 마지막에 쓴다. pos import-legacy는 파일마다 줄 수를 이 건수와 맞춰 본다.
  const manifest = { exportedAt: new Date().toISOString(), counts: {}, unknownCollections: unknown };
  for (const c of COLLECTIONS) manifest.counts[c] = await dump(db.collection(c), path.join(outDir, `${c}.jsonl`));
  for (const s of SUBCOLLECTIONS) {
    const key = `${s.parent}__${s.name}`;
    // collectionGroup은 이름이 같은 하위 컬렉션을 모두 읽으므로 s.parent/{문서}/s.name 아래 것만 남긴다.
    manifest.counts[key] = await dump(
      db.collectionGroup(s.name),
      path.join(outDir, `${key}.jsonl`),
      (d) => ({ _parentId: d.ref.parent.parent?.id ?? null }),
      (d) => d.ref.parent.parent?.parent?.id === s.parent && !d.ref.parent.parent?.parent?.parent,
    );
  }
  fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2), { flag: "wx", mode: 0o600 });
  console.log("끝:", manifest.counts);
  if (unknown.length) console.log(`이 도구가 모르는 컬렉션(내보내지 않음): ${unknown.join(", ")}`);
  console.log(`저장한 곳: ${outDir}`);
  console.log("고객 정보가 암호 없이 들어 있어요. 옮기기가 끝나면 폴더와 서비스 계정 키를 지우세요.");
}

main().catch((e) => {
  console.error("내보내기 실패:", e.message);
  process.exit(1);
});
