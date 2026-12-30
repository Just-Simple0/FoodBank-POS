// 예전 앱(Firestore) → 이 PC의 폴더(컬렉션마다 JSONL 파일과 manifest.json).
// - 읽기만 한다. Firestore에 아무것도 쓰거나 지우지 않는다.
// - 데이터는 --out 폴더에만 남는다. 다른 곳으로 보내지 않는다.
// - 순서와 주의는 docs/migration.md. 서비스 계정 키는 읽기 전용 역할로 만들고, 끝나면 키와 폴더를 지운다.
//
// 메인 PC에서는 릴리스의 FoodBankPOS-migration-<버전>.zip을 풀어 앱에 든 node.exe로 돌린다(npm이 필요 없다).
//   $env:GOOGLE_APPLICATION_CREDENTIALS="C:\pos-move\key.json"   (PowerShell)
//   node export.mjs --count            문서 수만 센다(읽기 횟수 가늠)
//   node export.mjs --out <폴더>       내보내기(아직 없는 폴더: 도구가 만들고 이 계정만 열게 막음)

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { applicationDefault, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { COLLECTIONS, encode, unknownCollections } from "./encode.mjs";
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

// 이름이 비슷한 다른 프로젝트의 키를 잘못 쓴 것을 바로 알아보게, 어느 프로젝트에서 읽는지 먼저 보인다(키 내용은 보이지 않는다).
let projectId;
try {
  projectId = JSON.parse(fs.readFileSync(process.env.GOOGLE_APPLICATION_CREDENTIALS, "utf8").replace(/^\uFEFF/, "")).project_id;
} catch {
  // 아래에서 함께 알린다.
}
if (typeof projectId !== "string" || !projectId) {
  console.error(`서비스 계정 키 파일을 읽지 못했어요: ${process.env.GOOGLE_APPLICATION_CREDENTIALS}`);
  process.exit(2);
}
console.log(`Firebase 프로젝트: ${projectId}`);

initializeApp({ credential: applicationDefault(), projectId });
const db = getFirestore();

async function dump(query, file) {
  const out = fs.createWriteStream(file, { flags: "wx", mode: 0o600 });
  let last = null;
  let n = 0;
  for (;;) {
    let q = query.orderBy("__name__").limit(PAGE);
    if (last) q = q.startAfter(last);
    const snap = await q.get();
    if (snap.empty) break;
    for (const d of snap.docs) {
      if (!out.write(JSON.stringify({ ...encode(d.data()), _id: d.id, _path: d.ref.path }) + "\n")) {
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

/** 고객이 하나도 없으면 다른 프로젝트의 키일 때가 많다. 빈 내보내기는 옮기기와 맞춰 보기를 모두 통과하므로 여기서 멈춘다. */
async function requireCustomers() {
  if ((await db.collection("customers").limit(1).get()).empty) {
    throw new Error(`이 프로젝트(${projectId})에는 고객이 하나도 없어요. 예전 앱의 프로젝트에서 받은 키인지 확인하세요.`);
  }
}

let madeDir = null;

async function main() {
  await requireCustomers();
  const unknown = unknownCollections((await db.listCollections()).map((c) => c.id));
  if (values.count) {
    console.log("문서 수만 셉니다(내용은 읽지 않음).");
    let total = 0;
    for (const c of COLLECTIONS) {
      const n = (await db.collection(c).count().get()).data().count;
      total += n;
      console.log(`  ${c}: ${n}`);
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
  madeDir = outDir;
  // manifest.json은 모든 파일을 다 쓴 뒤 마지막에 쓴다. pos import-legacy는 파일마다 줄 수를 이 건수와 맞춰 본다.
  const manifest = { exportedAt: new Date().toISOString(), counts: {}, unknownCollections: unknown };
  for (const c of COLLECTIONS) manifest.counts[c] = await dump(db.collection(c), path.join(outDir, `${c}.jsonl`));
  fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2), { flag: "wx", mode: 0o600 });
  console.log("끝:", manifest.counts);
  if (unknown.length) console.log(`이 도구가 모르는 컬렉션(내보내지 않음): ${unknown.join(", ")}`);
  console.log(`저장한 곳: ${outDir}`);
  console.log("고객 정보가 암호 없이 들어 있어요. 옮기기가 끝나면 폴더와 서비스 계정 키를 지우세요.");
}

main().catch((e) => {
  console.error("\n내보내기 실패:", e.message);
  // gRPC 8 = RESOURCE_EXHAUSTED
  if (e.code === 8) console.error("무료 요금제의 하루 읽기 한도(5만 회)를 다 쓴 것일 수 있어요. 한도는 태평양 시각 자정(한국 시각 오후 4~5시)에 풀려요. 그때까지는 예전 앱도 멈출 수 있어요.");
  if (madeDir) console.error(`덜 내보낸 폴더가 남았어요. 고객 정보가 들어 있으니 지우고, 처음부터 다시 하세요: ${madeDir}`);
  process.exit(1);
});
