import { notesBetween, type Note } from "./changelog.js";
import type { Queryable } from "./db.js";
import { notify } from "./access.js";
import { isNewer, type UpdateStatus } from "./ops/update.js";

/**
 * 책임자 화면 업데이트 안내(설계 6장).
 * - 하루 한 번 GitHub Releases의 최신 버전을 확인해, 새 버전이 있으면 책임자 알림(update_available)을 남긴다.
 *   열린 알림이 있으면 새로 쌓지 않고 버전만 고친다. 책임자가 닫은 버전은 다시 알리지 않는다. 그 버전 이상이 깔리면 닫는다.
 * - 업데이트는 자동으로 하지 않는다. .exe 설치에서는 책임자가 화면에서 누르면 별도 작업(pos update)이 돈다.
 */

/** 화면에서 업데이트할 수 있는지. screen: 책임자 화면의 버튼(.exe로 설치한 메인 PC). unavailable: 설치 파일로 깐 곳이 아님(개발 PC 등). */
export type UpdateMode = "screen" | "unavailable";

interface UpdateView {
  current: string;
  latest: string | null;
  newer: boolean;
  checkedAt: string | null;
  /** 마지막 확인이 실패했으면 그 이유. */
  checkError: string | null;
  /** 새 버전이 있을 때만: 지금 버전 뒤로 바뀌는 점. 아직 받지 못했으면 null. */
  notes?: Note[] | null;
  mode: UpdateMode;
  /** 마지막 업데이트 진행 상황. */
  run: UpdateStatus | null;
  /** 지금 업데이트가 도는 중인지(오래된 진행 기록은 아님). */
  running: boolean;
}

/** pos start가 넣는 업데이트 도구. 테스트에서는 가짜. */
export interface UpdateControl {
  current: string;
  mode: UpdateMode;
  /** 최신 공개 버전(초안·시험판 제외). */
  latest: () => Promise<string>;
  /** 그 버전의 태그에 있는 바뀐 점. 받지 못하면 예외. */
  notes?: (version: string) => Promise<Note[]>;
  readStatus: () => UpdateStatus | null;
  /** 화면·터미널 공통 업데이트 잠금을 누가 잡고 있는지(터미널의 pos update 포함). */
  busy: () => boolean;
  /** 업데이트 작업을 띄운다(책임자 화면에서 누름). 잠금을 잡고 queued를 남긴 뒤 띄운다. 잠금을 못 잡으면 UpdateBusyError, 그 밖의 실패도 예외. reload: 끝나면 모든 PC의 화면도 새로 고침. */
  launch: (to: string, reload: boolean) => Promise<void>;
}

/** 다른 업데이트가 잠금을 잡고 있어 띄우지 않았다(아무것도 쓰지 않음). */
export class UpdateBusyError extends Error {
  constructor() {
    super("업데이트가 이미 진행 중이에요.");
    this.name = "UpdateBusyError";
  }
}

const UPDATE_FIRST_MS = 60_000;
const UPDATE_EVERY_MS = 24 * 60 * 60_000;

/** 확인 결과에 맞춰 알림을 고친다. */
export async function syncUpdateNotice(db: Queryable, current: string, latest: string): Promise<void> {
  if (!isNewer(latest, current)) {
    // 그 버전 이상이 깔렸으면 열린 안내를 닫는다(책임자가 누른 것이 아니라 resolved_by는 비워 둔다).
    const { rows } = await db.query<{ id: number; version: string | null }>(
      "SELECT id, detail->>'version' AS version FROM notifications WHERE kind = 'update_available' AND resolved_at IS NULL",
    );
    const done = rows.filter((r) => !r.version || !isNewer(r.version, current)).map((r) => r.id);
    if (done.length) await db.query("UPDATE notifications SET resolved_at = now() WHERE id = ANY($1::bigint[])", [done]);
    return;
  }
  const { rowCount } = await db.query(
    `UPDATE notifications SET detail = jsonb_build_object('version', $1::text, 'current', $2::text)
      WHERE kind = 'update_available' AND resolved_at IS NULL`,
    [latest, current],
  );
  if (rowCount) return;
  const { rows: seen } = await db.query("SELECT 1 FROM notifications WHERE kind = 'update_available' AND detail->>'version' = $1 LIMIT 1", [latest]);
  if (!seen.length) await notify(db, "update_available", { version: latest, current });
}

export class UpdateChecker {
  private latest: string | null = null;
  private checkedAt: Date | null = null;
  private checkError: string | null = null;
  private pending: Promise<void> | null = null;
  private notes: { version: string; list: Note[] } | null = null;
  private notesPending: Promise<void> | null = null;

  constructor(
    private readonly db: Queryable,
    readonly control: UpdateControl,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** 지금 확인한다(같은 때 여러 번 불러도 한 번만). 실패는 기록만 하고 예외를 내지 않는다. */
  check(): Promise<void> {
    this.pending ??= (async () => {
      try {
        const v = await this.control.latest();
        this.latest = v;
        this.checkError = null;
        await syncUpdateNotice(this.db, this.control.current, v);
        // 확인과 업데이트는 이 글을 기다리지 않는다.
        void this.loadNotes();
      } catch (e) {
        this.checkError = e instanceof Error ? e.message : String(e);
      } finally {
        this.checkedAt = this.now();
        this.pending = null;
      }
    })();
    return this.pending;
  }

  /** 새 버전의 바뀌는 점을 한 번 받아 둔다. 받지 못하면 다음에 확인할 때 다시 받고, 업데이트는 그대로 할 수 있다. */
  loadNotes(): Promise<void> {
    const v = this.latest;
    if (!v || !this.control.notes || !isNewer(v, this.control.current) || this.notes?.version === v) return Promise.resolve();
    this.notesPending ??= this.control
      .notes(v)
      .then((list) => void (this.notes = { version: v, list }))
      .catch(() => undefined)
      .finally(() => (this.notesPending = null));
    return this.notesPending;
  }

  /** 마지막 업데이트로 지금 버전이 됐으면 그 버전과, 모든 PC를 새로 고치기로 했는지. 실패해서 되돌렸거나 그 뒤 다른 버전이 깔렸으면 null. */
  applied(): { to: string; reload: boolean } | null {
    const s = this.control.readStatus();
    return s?.state === "done" && s.ok === true && s.from !== s.to && s.to === this.control.current ? { to: s.to, reload: s.reload === true } : null;
  }

  view(running: (s: UpdateStatus | null) => boolean): UpdateView {
    const run = this.control.readStatus();
    const { current } = this.control;
    const newer = this.latest !== null && isNewer(this.latest, current);
    return {
      current,
      latest: this.latest,
      newer,
      ...(newer && { notes: this.notes?.version === this.latest ? notesBetween(this.notes.list, current, this.latest) : null }),
      checkedAt: this.checkedAt?.toISOString() ?? null,
      checkError: this.checkError,
      mode: this.control.mode,
      run,
      running: running(run),
    };
  }

  /** 앱이 켜져 있는 동안 하루 한 번 확인. 멈추는 함수를 돌려준다. */
  schedule(onError: (e: Error) => void = () => undefined): () => void {
    const tick = () => void this.check().catch(onError);
    const first = setTimeout(tick, UPDATE_FIRST_MS);
    const every = setInterval(tick, UPDATE_EVERY_MS);
    first.unref?.();
    every.unref?.();
    return () => {
      clearTimeout(first);
      clearInterval(every);
    };
  }
}
