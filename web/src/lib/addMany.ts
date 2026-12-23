import { useEffect, useRef, useState } from "react";
import { ApiError } from "../api/client";
import { dismissToast, toastError, toastInfo, toastUndo } from "../components/toast";
import { josa } from "./josa";

/**
 * 여러 건 이어서 추가와 저장 전 점검(#38)의 규칙. 상품 추가와 고객 추가가 같이 쓰고, 칸은 저마다 정한다.
 * 적어 둔 것은 이 화면에만 있다(닫거나 새로 고치면 사라진다).
 */

/** 한 번에 넣는 최대 건수(서버 server/src/batch.ts와 같음). */
export const MAX_MANY = 50;

/** 적어 둔 한 건. 고치면 form이 새 값(새 객체)으로 바뀌고 key와 자리는 그대로다. */
export interface Jot<F> {
  key: number;
  form: F;
}

/** 단위(적어 둔 3건, 4명 점검하기)와 부르는 말. */
export interface ManyWords {
  unit: "건" | "명";
  /** 이름을 적지 않은 것을 부를 때. */
  nameless: string;
}

interface Config<F extends object> {
  words: ManyWords;
  empty: () => F;
  /** 앞 건의 값을 남겨 두는 칸. */
  carry: readonly (keyof F)[];
  nameOf: (f: F) => string;
  changed: (a: F, b: F) => (keyof F)[];
  /** 지금 칸의 값. */
  form: F;
  /** 점검에서 돌아온 값으로 칸을 채운다. 처음 값(고쳤는지 견주는 것)은 그대로 두고, 점검에서 고친 칸의 오류만 지운다. */
  refill: (f: F, fixed: readonly (keyof F)[]) => void;
  /** 칸을 이 값으로 새로 채운다(오류를 지우고, 이것을 '아직 안 고친 값'으로 삼고, 초점은 첫 칸으로). */
  fill: (f: F) => void;
  focusFirst: () => void;
}

export type Many<F extends object> = ReturnType<typeof useAddMany<F>>;

export function useAddMany<F extends object>(cfg: Config<F>) {
  const { words, form } = cfg;
  const [jots, setJots] = useState<readonly Jot<F>[]>([]);
  /** 불러와 고치는 중인 것. */
  const [loadedKey, setLoadedKey] = useState<number | null>(null);
  const [carried, setCarried] = useState<Partial<F>>({});
  /** 「앞과 같게」가 붙은 칸(고치면 빠진다). */
  const [kept, setKept] = useState<readonly (keyof F)[]>([]);
  /** 점검 중인지. 점검하는 동안 칸의 값은 숨어 있을 뿐 그대로다. */
  const [checking, setChecking] = useState(false);
  /** 점검하러 올 때 칸에 적혀 있던 건. 돌아가면 다시 칸으로 간다. */
  const currentKey = useRef<number | null>(null);
  const seq = useRef(0);

  const latest = useRef({ jots, checking, cfg });
  useEffect(() => {
    latest.current = { jots, checking, cfg };
  });

  /** 다음에 그려진 뒤 초점을 둘 곳. */
  const want = useRef<(() => void) | null>(null);
  useEffect(() => {
    const go = want.current;
    want.current = null;
    go?.();
  });
  const focusJot = (key: number) => document.querySelector<HTMLElement>(`[data-jot="${key}"]`)?.focus();

  // 되돌리기 알림은 적던 판이 있는 동안에만 뜻이 있다. 잇달아 빼도 알림은 하나만 두고 마지막에 뺀 것을 부른다(쌓이면 화면 위의 찾기 칸과 단추를 가린다).
  // 되돌리면 그 앞에 뺀 것이 이어서 나와 하나씩 모두 되돌릴 수 있다.
  const removed = useRef<{ list: { jot: Jot<F>; at: number }[]; toast: string | null }>({ list: [], toast: null });
  const dropUndo = () => {
    const id = removed.current.toast;
    removed.current = { list: [], toast: null };
    if (id !== null) dismissToast(id);
  };
  function offerUndo() {
    const r = removed.current;
    const last = r.list.at(-1);
    if (!last) return;
    r.toast = toastUndo(
      `${josa(`‘${nameOf(last.jot.form)}’`, "을/를")} 뺐어요.`,
      () => {
        r.toast = null;
        r.list.pop();
        if (putBackRemoved(last.jot, last.at)) offerUndo();
        else r.list = [];
      },
      {
        replace: r.toast,
        onGone() {
          r.list = [];
          r.toast = null;
        },
      },
    );
  }
  /** 뺀 것을 있던 자리에 다시 넣는다. 꽉 찼으면 false. */
  function putBackRemoved(jot: Jot<F>, i: number): boolean {
    const now = latest.current;
    if (now.jots.length >= (now.checking ? MAX_MANY : MAX_MANY - 1)) {
      toastInfo(`한 번에 ${MAX_MANY}${words.unit}까지라 다시 넣지 못했어요.`);
      return false;
    }
    want.current = () => {
      // 초점을 놓으면 알림(sonner)이 누르기 전에 있던 자리로 돌려준다. 그 자리가 없어졌으면 다시 넣은 것으로.
      const el = document.activeElement;
      if (el instanceof HTMLElement && el.closest("[data-sonner-toaster]")) el.blur();
      if (document.activeElement === document.body) focusJot(jot.key);
    };
    const at = Math.min(i, now.jots.length);
    setJots([...now.jots.slice(0, at), jot, ...now.jots.slice(at)]);
    return true;
  }
  useEffect(() => dropUndo, []);

  const blank = (c: Partial<F> = carried): F => ({ ...cfg.empty(), ...c });
  const filledCarry = (c: Partial<F>) => cfg.carry.filter((k) => String(c[k] ?? "").trim() !== "");
  const loadedIndex = jots.findIndex((j) => j.key === loadedKey);
  const loaded = loadedIndex >= 0 ? jots[loadedIndex]! : null;
  /** 지금 칸에 새로 적던 것이 있는지. 이어 쓰는 칸만 바꾼 것은 아직 적지 않은 것으로 본다. */
  const hasCurrent = !loaded && cfg.changed(form, blank()).some((k) => !cfg.carry.includes(k));
  /** 지금 칸에 잃어버릴 것이 있는지(알약을 불러오기 전에 묻는다). */
  const atRisk = loaded ? cfg.changed(form, loaded.form).length > 0 : hasCurrent;
  const nameOf = (f: F) => cfg.nameOf(f).trim() || words.nameless;

  function startBlank(c: Partial<F> = carried) {
    setLoadedKey(null);
    setKept(filledCarry(c));
    cfg.fill(blank(c));
  }

  return {
    words,
    jots,
    loaded,
    loadedIndex,
    kept,
    checking,
    hasCurrent,
    atRisk,
    nameOf,
    /** 지금 칸에 적던 것의 이름. */
    currentName: nameOf(form),
    /** 버릴 때 알릴 말. 쌓은 것이 없으면 null. */
    discard: jots.length
      ? {
          title: `적어 둔 ${jots.length}${words.unit}까지 버릴까요?`,
          item: `아직 저장하지 않았어요. 닫으면 적어 둔 ${jots.length}${words.unit}${atRisk && !checking ? `과 지금 적은 내용이` : "이"} 모두 사라져요.`,
        }
      : null,
    /** 점검할 건수(쌓은 것 + 지금 적던 것). */
    count: jots.length + (hasCurrent && !checking ? 1 : 0),

    /** 「하나 더」: 지금 건을 쌓고 칸을 비운다. 빈 칸·형식은 부르는 쪽이 먼저 본다. 꽉 찼으면 false. */
    push(f: F = form): boolean {
      // 지금 칸에 적는 것까지 더해 MAX_MANY가 되도록 한 자리는 남긴다.
      if (jots.length >= MAX_MANY - 1) {
        toastInfo(`한 번에 ${MAX_MANY}${words.unit}까지예요. 점검해서 추가한 뒤 이어서 적어 주세요.`);
        return false;
      }
      const c: Partial<F> = {};
      for (const k of cfg.carry) c[k] = f[k];
      setJots([...jots, { key: ++seq.current, form: f }]);
      setCarried(c);
      startBlank(c);
      return true;
    },
    /** 알약을 칸에 불러온다(적던 것은 사라진다. 물어보는 것은 부르는 쪽이). */
    load(key: number) {
      const j = jots.find((x) => x.key === key);
      if (!j) return;
      setLoadedKey(key);
      setKept([]);
      cfg.fill(j.form);
    },
    /** 「고쳐서 넣기」: 같은 자리로 돌려놓고 칸을 비운다. */
    putBack(f: F = form) {
      if (!loaded) return;
      setJots(jots.map((j) => (j.key === loaded.key ? { ...j, form: f } : j)));
      startBlank();
    },
    /** 「고치지 않기」. */
    unload: () => startBlank(),
    /** 이어 쓰던 칸을 고치면 표시를 뗀다. */
    touch(k: keyof F) {
      if (kept.includes(k)) setKept(kept.filter((x) => x !== k));
    },
    /** 점검에서 고친 것. */
    update: (key: number, f: F) => setJots(jots.map((j) => (j.key === key ? { ...j, form: f } : j))),
    /** 바로 빼고, 위쪽 알림에서 되돌릴 수 있게 한다. 초점은 옆의 것으로, 하나 남은 것이면 첫 칸으로. */
    remove(key: number) {
      const i = jots.findIndex((j) => j.key === key);
      if (i < 0) return;
      const gone = jots[i]!;
      const next = jots[i + 1] ?? jots[i - 1];
      setJots(jots.filter((j) => j.key !== key));
      // 불러와 고치던 것을 뺐으면 빈 칸으로 돌아가고, 초점도 첫 칸으로 간다(fill).
      if (key === loadedKey) startBlank();
      else want.current = () => (next ? focusJot(next.key) : checking ? undefined : cfg.focusFirst());
      removed.current.list.push({ jot: gone, at: i });
      offerUndo();
    },
    /** 「N건 점검하기」: 지금 적던 것도 함께(빈 칸·형식은 점검에서 보인다). */
    toCheck() {
      currentKey.current = null;
      if (hasCurrent) {
        currentKey.current = ++seq.current;
        setJots([...jots, { key: currentKey.current, form }]);
      }
      setChecking(true);
    },
    /** 「적는 곳으로」: 적던 것은 다시 칸으로 돌아간다. */
    toWrite() {
      const cur = jots.find((j) => j.key === currentKey.current);
      if (cur) {
        setJots(jots.filter((j) => j !== cur));
        cfg.refill(cur.form, cfg.changed(cur.form, form));
        setKept(kept.filter((k) => cur.form[k] === carried[k]));
      } else if (currentKey.current !== null) startBlank();
      currentKey.current = null;
      setChecking(false);
    },
    /** 저장을 시작하면 되돌리기를 거둔다(저장하는 사이 다시 들어온 것이 함께 저장된 줄 알지 않게). */
    dropUndo,
    clear() {
      dropUndo();
      setJots([]);
      setLoadedKey(null);
      setCarried({});
      setKept([]);
      setChecking(false);
      currentKey.current = null;
    },
  };
}

// ── 점검 결과와 저장 ─────────────────────────────────────────────

/** 점검 줄 하나의 결과. wait: 등록된 것과 아직 견주지 못했다. */
export interface CheckResult {
  state: "ok" | "warn" | "error" | "wait";
  messages: string[];
}

export function countResults(rows: readonly CheckResult[]) {
  const n = (s: CheckResult["state"]) => rows.filter((r) => r.state === s).length;
  return { ok: n("ok"), warn: n("warn"), error: n("error"), wait: n("wait") };
}

/** 같은 값을 쓰는 다른 줄 가운데 가장 앞의 것(0부터). 없으면 -1. key가 null인 줄은 견주지 않는다. */
export function twinOf(keys: readonly (string | null)[], i: number): number {
  return keys[i] === null ? -1 : keys.findIndex((k, n) => n !== i && k === keys[i]);
}

/** 서버가 막은 줄(server/src/batch.ts의 BlockedRow). */
export interface BlockedRow {
  row: number;
  code: string;
  [detail: string]: unknown;
}

/**
 * 한 번에 저장. 실패하면 하나도 저장되지 않고, 막힌 줄이 있으면 onBlocked로 알려 준다.
 * 답을 받지 못했으면(연결 끊김) 저장됐는지 알 수 없다. 결과를 알 때까지 줄을 바꾸지 못하게 하고(unsure), 앞서 보낸 것을 같은 요청 번호로
 * 그대로 다시 보내 확인한다. 그사이 고쳐서 새 번호로 보내면 이미 들어간 것과 겹친다(승인 요청은 겹친 고객 점검에도 걸리지 않는다).
 */
export function useBatchSave<F extends object>(jots: readonly Jot<F>[]) {
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const attempt = useRef<{ id: string; sig: string; send: () => Promise<unknown> } | null>(null);
  const [unsureOf, setUnsureOf] = useState<readonly Jot<F>[] | null>(null);
  /** 서버가 막은 까닭. 그 줄을 고치면(form이 바뀌면) 저절로 없어진다. */
  const [blocked, setBlocked] = useState<ReadonlyMap<F, string>>(new Map());
  /** 눈여겨볼 줄로 초점을 옮긴다. */
  const [attention, setAttention] = useState<{ key: number } | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  return {
    saving,
    busy,
    blocked,
    attention,
    /** 앞서 보낸 것이 저장됐는지 모른다. 줄을 고치거나 빼지 못하게 막아야 한다. */
    unsure: unsureOf === jots,
    async save<R>(o: {
      payload: unknown;
      send: (requestId: string) => Promise<R>;
      /** open: 판이 아직 열려 있는지(저장하는 사이 버리고 나갔으면 false). */
      onSaved: (r: R, open: boolean) => void;
      /** 막힌 줄의 까닭. null이면 오류로 두지 않는다(다시 살펴보기만 하면 되는 줄). */
      reason: (r: BlockedRow) => string | null;
      onBlocked?: (rows: BlockedRow[]) => Promise<unknown> | void;
    }) {
      if (busy.current) return;
      busy.current = true;
      setSaving(true);
      const sig = JSON.stringify(o.payload);
      // 모르는 동안에는 앞서 보낸 그대로. 아니면 지금 것을 보내되, 내용이 같으면 번호는 그대로 쓴다.
      if (!attempt.current || unsureOf !== jots) {
        const id = attempt.current?.sig === sig ? attempt.current.id : crypto.randomUUID();
        attempt.current = { id, sig, send: () => o.send(id) };
      }
      try {
        const r = (await attempt.current.send()) as R;
        o.onSaved(r, alive.current);
      } catch (err) {
        if (!alive.current) {
          toastError(err, "저장하지 못했어요. 잠시 뒤 다시 눌러 주세요.");
          return;
        }
        const rows = err instanceof ApiError && err.code === "BATCH_BLOCKED" && Array.isArray(err.details?.rows) ? (err.details.rows as BlockedRow[]) : null;
        if (rows) {
          const next = new Map<F, string>();
          for (const r of rows) {
            const why = o.reason(r);
            const j = jots[r.row - 1];
            if (j && why !== null) next.set(j.form, why);
          }
          setBlocked(next);
          setUnsureOf(null);
          await o.onBlocked?.(rows);
          const first = jots[(rows[0]?.row ?? 0) - 1];
          if (first && alive.current) setAttention({ key: first.key });
        } else if (!(err instanceof ApiError) || err.status === 0 || err.status >= 500) setUnsureOf(jots);
        toastError(err, "저장하지 못했어요. 잠시 뒤 다시 눌러 주세요.");
      } finally {
        busy.current = false;
        if (alive.current) setSaving(false);
      }
    },
  };
}

// ── 추가한 뒤 목록에서 ───────────────────────────────────────────

/** 방금 추가한 것. 목록이 맨 위에 보여 주고(first=), 거르거나 정렬을 바꾸면 비운다. 초록으로 물드는 것은 markSaved가 한다. */
export function useJustAdded() {
  const [ids, setIds] = useState<readonly number[]>([]);
  return {
    ids,
    add: setIds,
    clear() {
      if (ids.length) setIds([]);
    },
  };
}
