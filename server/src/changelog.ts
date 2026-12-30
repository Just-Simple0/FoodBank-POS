import { isNewer, parseVersion } from "./ops/update.js";

/**
 * 버전마다 바뀐 점을 적은 글(CHANGELOG.md)을 읽는다. 앱에 함께 넣은 것과, 업데이트하기 전에 새 버전의 태그에서 받은 것이 같은 길로 온다.
 * 모양: `## 1.0.1` 아래에 `### 모두에게`와 `### 책임자에게만`, 그 아래 `- 한 줄`.
 * 받은 글은 글자로만 다룬다. HTML이나 링크, 굵게 표시가 있어도 적힌 그대로의 글자이고, 줄 수와 길이를 제한한다.
 */
export interface Note {
  version: string;
  everyone: string[];
  managers: string[];
}

const MAX_NOTES = 50;
const MAX_ITEMS = 40;
const MAX_LENGTH = 300;
/** 받을 때 이만큼까지만 읽는다. 새 버전이 위에 있어 잘려도 볼 것은 남는다. */
export const MAX_CHANGELOG_BYTES = 256 * 1024;

/** 글자로 보이지 않거나 글의 방향을 바꾸는 것. */
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

export function parseChangelog(text: string): Note[] {
  const notes: Note[] = [];
  let note: Note | null = null;
  let items: string[] | null = null;
  /** 앞 줄에 이어 쓴 것인지. 빈 줄이나 제목 뒤에는 새로 시작한다. */
  let open = false;
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.replace(HIDDEN, "").trim();
    const version = /^##\s+v?(\d+\.\d+\.\d+)(?!\S)/.exec(line)?.[1];
    if (version) {
      note = { version, everyone: [], managers: [] };
      // 같은 버전을 두 번 적었으면 위의 것만 쓴다.
      if (!notes.some((n) => n.version === version)) notes.push(note);
      items = null;
    } else if (/^##\s/.test(line)) {
      note = null;
    } else if (note && line.startsWith("#")) {
      // 누구에게 보일지 모르는 제목(잘못 적은 것도)이면 담당자에게 새지 않게 책임자 쪽에 둔다.
      items = /^###\s+모두에게$/.test(line) ? note.everyone : note.managers;
    } else if (note && line) {
      const item = /^[-*]\s+(.*)$/.exec(line)?.[1];
      const list: string[] = (items ??= note.managers);
      if (item === undefined && open && list.length) list[list.length - 1] += ` ${line}`;
      else list.push(item ?? line);
      open = true;
      continue;
    }
    open = false;
  }
  const tidy = (list: string[]) => list.slice(0, MAX_ITEMS).map((s) => (s.length > MAX_LENGTH ? `${s.slice(0, MAX_LENGTH)}…` : s));
  return notes
    .sort((a, b) => (isNewer(a.version, b.version) ? -1 : 1))
    .slice(0, MAX_NOTES)
    .map((n) => ({ version: n.version, everyone: tidy(n.everyone), managers: tidy(n.managers) }));
}

/** after보다 새롭고 upTo까지의 글. 여러 버전을 건너뛰었으면 그 사이의 것이 모두 들어 있다. */
export const notesBetween = (notes: readonly Note[], after: string, upTo: string): Note[] =>
  notes.filter((n) => isNewer(n.version, after) && !isNewer(n.version, upTo));

/** 직원에게 보일 글. 담당자에게는 책임자에게만 해당하는 글을 보내지 않고, 볼 것이 없는 버전은 뺀다. */
export function notesFor(role: "staff" | "manager", notes: readonly Note[]): (Pick<Note, "version" | "everyone"> & { managers?: string[] })[] {
  if (role === "manager") return notes.filter((n) => n.everyone.length || n.managers.length);
  return notes.filter((n) => n.everyone.length).map(({ version, everyone }) => ({ version, everyone }));
}

/** 어디까지 봤는지 적기 전부터 쓰던 직원은 1.0.0까지 본 것으로 친다(migrations/016). */
const BEFORE_NOTES = "1.0.0";
export const seenOf = (version: string | null): string => (version && parseVersion(version) ? version : BEFORE_NOTES);

export const DEFAULT_CHANGELOG_BASE = "https://raw.githubusercontent.com/Just-Simple0/FoodBank-POS";

/** 새 버전의 태그에 있는 글을 받는다. 업데이트하기 전에 보여 줄 뿐이라, 받지 못하면 예외를 내고 부른 쪽이 넘어간다. */
export async function fetchChangelog(fetchImpl: typeof fetch, version: string, base = DEFAULT_CHANGELOG_BASE): Promise<Note[]> {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`버전이 올바르지 않아요: ${version}`);
  const r = await fetchImpl(`${base.replace(/\/+$/, "")}/v${version}/CHANGELOG.md`, {
    headers: { "User-Agent": "foodbank-pos-updater" },
    signal: AbortSignal.timeout(5_000),
  });
  if (!r.ok || !r.body) throw new Error(`바뀌는 점을 받지 못했어요(HTTP ${r.status}).`);
  const parts: Buffer[] = [];
  let size = 0;
  // 다 차면 멈춘다. for await를 빠져나오면 남은 것은 받지 않고 끊는다.
  for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
    parts.push(Buffer.from(chunk));
    size += chunk.length;
    if (size >= MAX_CHANGELOG_BYTES) break;
  }
  const notes = parseChangelog(Buffer.concat(parts).subarray(0, MAX_CHANGELOG_BYTES).toString("utf8"));
  if (!notes.some((n) => n.version === version)) throw new Error(`${version}의 바뀌는 점이 없어요.`);
  return notes;
}
