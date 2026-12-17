import fs from "node:fs";
import { parseEnv } from "node:util";
import { APP_DB, TEST_INSTALL_KEY } from "../ops/setup.js";

/**
 * 가짜 내보내기 연습(pos import-legacy --practice)을 넣을 DB가 버려도 되는 연습용 DB인지 확인한다.
 * 가짜 데이터가 새로 설치한 실제 서버 DB(아직 비어 있는)에 들어가면 지울 수 없고(백업 되살리기뿐) 실제 이전도 막힌다.
 * 그래서 연습은 설치 설정을 다시 쓰지 않고, 따로 지정한 이름이 _practice로 끝나는 DB에서만 한다.
 */
export const PRACTICE_SUFFIX = "_practice";

/** postgres URL의 DB 이름. 읽을 수 없으면 null. */
export function dbNameOf(url: string): string | null {
  try {
    const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
    return name || null;
  } catch {
    return null;
  }
}

/** 설치 설정 파일(pos.env)의 DATABASE_URL. 파일이 없으면 null, 읽을 수 없으면 "unreadable". */
export function installedDatabaseUrl(envFile: string): string | null | "unreadable" {
  if (!fs.existsSync(envFile)) return null;
  try {
    return parseEnv(fs.readFileSync(envFile, "utf8")).DATABASE_URL ?? null;
  } catch {
    return "unreadable";
  }
}

/**
 * 연습해도 되는 DB면 null, 아니면 거부 이유.
 * - fromShell: DATABASE_URL을 설정 파일(pos.env, .env)이 아니라 이 명령을 띄운 창에서 직접 정했는지.
 * - dbName: 실제로 접속한 DB 이름(SELECT current_database()).
 * - installedUrl: 설치 설정 파일의 DATABASE_URL(없으면 null, 못 읽으면 "unreadable").
 */
export function practiceProblem(o: { fromShell: boolean; dbName: string; installedUrl: string | null | "unreadable" }): string | null {
  const how = `연습용 DB를 새로 만들고(이름은 ${PRACTICE_SUFFIX}로 끝나게, 예: pos_legacy${PRACTICE_SUFFIX}) 이 창에서 $env:DATABASE_URL로 정한 뒤 하세요. docs/migration.md 3번을 보세요.`;
  if (!o.fromShell) return `--practice는 설정 파일의 DB를 쓰지 않아요. ${how}`;
  if (o.dbName === APP_DB) return `${APP_DB}는 pos setup이 만든 실제 서버 DB예요. ${how}`;
  if (!o.dbName.endsWith(PRACTICE_SUFFIX)) return `연습용 DB 이름은 ${PRACTICE_SUFFIX}로 끝나야 해요(지금: ${o.dbName}). ${how}`;
  if (o.installedUrl === "unreadable") return "이 PC의 설치 설정(pos.env)을 읽지 못해 같은 DB인지 확인할 수 없어요. 관리자 권한 PowerShell에서 다시 하세요.";
  if (o.installedUrl !== null && dbNameOf(o.installedUrl) === o.dbName) return `이 PC의 설치 설정(pos.env)이 쓰는 DB와 같아요(${o.dbName}). ${how}`;
  return null;
}

/**
 * 시험용 합성 데이터를 설치 DB에 넣기 전(pos import-legacy --demo) 확인. 입력한 값이 DB 이름과 같으면 null, 아니면 거부 이유.
 * 앞뒤 공백과 따옴표는 무시한다(PowerShell에서 "foodbank_pos" | pos ...로 넘길 때).
 */
export function demoConfirmProblem(o: { dbName: string; typed: string | null }): string | null {
  if (o.typed === null) return "\n입력이 없어 넣지 않았어요. 관리자 권한 PowerShell 창에서 직접 실행하고 DB 이름을 입력하세요.";
  const typed = o.typed.trim().replace(/^["']|["']$/g, "");
  if (typed !== o.dbName) return `입력한 이름이 DB 이름(${o.dbName})과 달라 넣지 않았어요.`;
  return null;
}

/** 설정 파일에 시험 설치 표시(pos setup --test-install, .exe는 /TESTINSTALL=1)가 있는지. 파일이 없거나 표시가 없으면 false, 읽을 수 없으면 "unreadable". */
export function testInstallMarked(envFile: string): boolean | "unreadable" {
  if (!fs.existsSync(envFile)) return false;
  try {
    return parseEnv(fs.readFileSync(envFile, "utf8"))[TEST_INSTALL_KEY] === "1";
  } catch {
    return "unreadable";
  }
}

/**
 * 시험용 합성 데이터를 넣어도 되는 설치인지(pos import-legacy --demo). 되면 null, 아니면 거부 이유.
 * 시험 설치와 실제 설치는 DB 이름(foodbank_pos)이 같고, 실제 서버도 이전 전에는 비어 있어 DB만 보고는 구분할 수 없다.
 * 그래서 설치할 때 일부러 켠 시험 설치 표시가 그 DB를 가리키는 설정 파일에 있을 때만 넣는다.
 * - fromShell: DATABASE_URL을 설정 파일이 아니라 창에서 직접 정했는지(그러면 설정 파일의 표시가 그 DB에 대한 것이 아니다).
 * - marked: 이 명령이 읽은 설정 파일의 표시(testInstallMarked). 창의 환경 변수는 보지 않는다.
 */
export function demoInstallProblem(o: { fromShell: boolean; marked: boolean | "unreadable" }): string | null {
  if (o.fromShell) return "--demo는 설치 설정(pos.env)의 DB에만 넣어요. 이 창에서 정한 DATABASE_URL을 지우고(Remove-Item Env:DATABASE_URL) 다시 하세요.";
  if (o.marked === "unreadable") return "설치 설정(pos.env)을 읽지 못해 시험 설치인지 확인할 수 없어요. 관리자 권한 PowerShell에서 다시 하세요.";
  if (!o.marked)
    return "시험 설치가 아니라 넣지 않았어요(설치할 때 시험 설치로 만들지 않았어요). 실제 서버 PC라면 그대로 두세요. 시험 PC라면 docs/try-on-windows.md대로 시험 설치(/TESTINSTALL=1)로 다시 까세요.";
  return null;
}
