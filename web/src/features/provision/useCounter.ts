import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useState, useSyncExternalStore } from "react";
import { api, ApiError } from "../../api/client";
import { turnOf } from "../../api/turn";
import { postProvision, type Confirm } from "../../api/provision";
import { useActiveMe } from "../../app/Gate";
import { dismissToast, toastError, toastInfo, toastSuccess } from "../../components/toast";
import { alertBlocked } from "../../lib/alertSound";
import { todayKst } from "../../lib/format";
import { josa } from "../../lib/josa";
import { formatPoints } from "../../lib/points";
import { CounterSync, type CounterApi, type CounterNotice, type CounterReply, type CounterView } from "./counterSync";
import { forgetDraft, oldDrafts } from "./draft";
import { recordVisitor, type RecordOutcome } from "./recordVisitor";

/**
 * 창구 상태(counterSync.ts)를 이 직원의 QueryClient 안에 하나 둔다. 다른 화면에 갔다 와도 이어지고, 직원마다 자료가 따로라(app/desk.ts)
 * 못 보낸 것과 들고 있던 모습이 다음 직원에게 가지 않는다. 컴포넌트 밖 전역에는 두지 않는다.
 */
const HELD_KEY = ["counter", "held"] as const;
interface Held {
  who: string;
  sync: CounterSync;
  stop: () => void;
}

/** 새로 고쳐도 담던 고객이 이어지게 대기 번호만 이 탭에 적는다(이름 등은 적지 않는다). 직원이 다르면 쓰지 않는다. */
const ACTIVE_KEY = "pos.counter.on";

let looks = 0;
/** 접속 오류(PIN이 끝남 등)를 다른 요청처럼 다루게 QueryClient를 거친다(queryClient.ts). 끊겼는지는 브라우저 말고 우리가 본다(networkMode). */
function counterApi(qc: QueryClient, userId: number): CounterApi {
  return {
    look: (seen, on) => {
      const q = new URLSearchParams();
      if (seen) q.set("seen", seen);
      if (on !== null) q.set("on", String(on));
      // 답이 오지 않는 앞 요청에 얹히지 않게 부를 때마다 다른 이름으로.
      return qc.fetchQuery({ queryKey: ["counter", "look", ++looks], queryFn: () => api.get<CounterReply>(`/api/counter${q.size ? `?${q}` : ""}`), staleTime: 0, gcTime: 0, retry: false, networkMode: "always" });
    },
    send: (ops, on) => {
      type Sent = Awaited<ReturnType<CounterApi["send"]>>;
      return qc
        .getMutationCache()
        .build(qc, { networkMode: "always", gcTime: 0, mutationFn: () => api.post<Sent>("/api/counter/ops", { ops, on, by: userId }) })
        .execute(undefined);
    },
  };
}

function heldSync(qc: QueryClient, me: ReturnType<typeof useActiveMe>): CounterSync {
  const who = `${me.user.id}:${me.device.id}`;
  const had = qc.getQueryData<Held>(HELD_KEY);
  if (had?.who === who) {
    // 이름을 바꾼 직원.
    if (had.sync.me.name !== me.user.displayName) had.sync.me = { id: me.user.id, name: me.user.displayName };
    return had.sync;
  }
  had?.stop();
  const sync = new CounterSync({ me: { id: me.user.id, name: me.user.displayName }, api: counterApi(qc, me.user.id) });
  sync.notify = (n) => tell(n, sync.me.id);
  sync.onUnclear = (key) => void recordNow(qc, sync, key, {}, true);

  const on = new AbortController();
  const stop = () => {
    on.abort();
    offCache();
    offTurn?.();
    sync.dispose();
  };
  // 화면이 잠기면 하던 것만 마저 보내고 멈췄다가, 같은 직원이 돌아오면 이어 간다.
  const offTurn = turnOf(qc)?.add(sync);
  // 이 직원의 화면을 버리면(app/desk.ts) 이것도 지워진다. 그때 못 보낸 것까지 버린다.
  const offCache = qc.getQueryCache().subscribe((e) => {
    if (e.type === "removed" && (e.query.state.data as Held | undefined)?.sync === sync) stop();
  });
  window.addEventListener("online", () => sync.poke(), { signal: on.signal });
  // 못 보낸 것이나 됐는지 모르는 기록을 두고 창을 닫으려 하면 브라우저가 묻게 한다. 보낼 수 있는 것은 닫히는 순간에 마저 보낸다(번호가 있어 두 번 담기지 않는다).
  window.addEventListener("beforeunload", (e) => sync.wouldLose() && e.preventDefault(), { signal: on.signal });
  window.addEventListener(
    "pagehide",
    () => {
      const last = sync.lastWords();
      if (!last) return;
      const body = JSON.stringify({ ...last, by: me.user.id });
      void fetch("/api/counter/ops", { method: "POST", credentials: "same-origin", keepalive: true, headers: { "Content-Type": "application/json", Accept: "application/json" }, body }).catch(() => undefined);
    },
    { signal: on.signal },
  );

  qc.setQueryDefaults(["counter"], { gcTime: Infinity });
  qc.setQueryData<Held>(HELD_KEY, { who, sync, stop });
  for (const d of oldDrafts(me.user.id, todayKst())) {
    let left = d.visitors.length;
    for (const v of d.visitors) {
      const key = sync.adopt(v, () => --left === 0 && forgetDraft(d.key));
      if (v.customerId === d.active) sync.select(key);
    }
  }
  rememberActive(sync, me.user.id);
  return sync;
}

/** 새로 고친 뒤 담던 고객을 다시 고르고, 바뀔 때마다 적는다. */
function rememberActive(sync: CounterSync, userId: number) {
  let first = true;
  let written: string | null = null;
  sync.subscribe(() => {
    const { ready, active } = sync.snapshot();
    if (!ready) return;
    try {
      if (first) {
        first = false;
        const [who, id] = (sessionStorage.getItem(ACTIVE_KEY) ?? "").split(":").map(Number);
        const v = who === userId ? sync.snapshot().visitors.find((x) => x.id === id) : undefined;
        if (active === null && v) return sync.select(v.key);
      }
      const id = sync.visitor(sync.snapshot().active)?.id;
      const now = id ? `${userId}:${id}` : "";
      if (now === written) return;
      written = now;
      if (now) sessionStorage.setItem(ACTIVE_KEY, now);
      else sessionStorage.removeItem(ACTIVE_KEY);
    } catch {
      // 저장소가 막혀 있으면 새로 고칠 때 다시 고르면 된다.
    }
  });
}

export function useCounter(): { sync: CounterSync; view: CounterView } {
  const qc = useQueryClient();
  const me = useActiveMe();
  // 캐시를 비우면 버린 것을 계속 쓰지 않게, 그릴 때마다 지금 것을 본다(보통은 같은 것).
  const sync = heldSync(qc, me);
  return { sync, view: useSyncExternalStore(sync.subscribe, sync.snapshot) };
}

/** 물품 교환으로 넘어온 고객(다른 자리에서 기록한 뒤 못 들어간 물품을 더하러). 한 번만 쓴다. */
export function useHandoff() {
  const held = useQueryClient().getQueryData<Held>(HELD_KEY);
  const [customer] = useState(held?.sync.handoff ?? null);
  useEffect(() => {
    if (held) held.sync.handoff = null;
  }, [held]);
  return customer;
}

/** 창구가 보이는 동안 남의 변화를 본다. 다른 탭이나 창에 가려지면 쉬고, 돌아오면 바로 본다. */
export function useWatchCounter(sync: CounterSync) {
  useEffect(() => {
    let off: (() => void) | null = null;
    sync.onScreen = true;
    const look = () => {
      if (document.visibilityState === "hidden") {
        off?.();
        off = null;
      } else off ??= sync.watch();
    };
    look();
    document.addEventListener("visibilitychange", look);
    return () => {
      document.removeEventListener("visibilitychange", look);
      off?.();
      sync.onScreen = false;
    };
  }, [sync]);
}

/** 'YYYY-MM-DD' → '12. 3.' */
export const monthDay = (day: string) => day.split("-").slice(1).map((n) => `${Number(n)}.`).join(" ");
export const monthlyText = (name: string, day: string) => `${name}님은 이번 달 ${monthDay(day)}에 이미 받아 갔어요.\n한 달에 한 번만 제공할 수 있어요.`;
const linesText = (lines: readonly { name: string; quantity: number }[]) => lines.map((l) => `${l.name} ${l.quantity}개`).join(", ");

/** 창구 안에서 보일 곳이 없는 일을 알림으로. 담은 것이 반영되지 않은 일은 읽고 닫을 때까지 남긴다. */
function tell(n: CounterNotice, meId: number) {
  switch (n.type) {
    case "refused": {
      if (n.op === "add_visitor") {
        if (n.code === "MONTHLY_LIMIT" && n.visitDate && n.name) {
          alertBlocked();
          return toastError(null, monthlyText(n.name, n.visitDate));
        }
        return toastError(null, `${n.name ? `${josa(`${n.name}님`, "을/를")} 대기에 넣지 못했어요.` : "이 PC에 남아 있던 대기 고객 한 분을 옮기지 못했어요."} \n${n.message}`);
      }
      if (n.op === "note") return toastError(null, n.message);
      alertBlocked();
      return toastError(null, `${n.name ? `${n.name}님에게 ` : ""}${n.what ? `${josa(n.what, "을/를")} ` : ""}담지 못했어요. \n${n.message}`);
    }
    case "not-removed":
      return toastError(null, `그사이 다른 자리에서 ${n.name ? `${n.name}님의 ` : ""}담은 것을 바꿔서 빼지 않았어요. \n확인하고 다시 빼 주세요.`);
    case "handled": {
      const who = n.by && n.by.id !== meId ? `${n.by.name}님이 ` : "다른 자리에서 ";
      if (n.reason !== "recorded") {
        const why = n.reason === "removed" ? `${who}대기에서 뺐어요.` : n.reason === "day" ? "날이 바뀌어 대기가 비워졌어요." : "대기에 없는 고객이에요. 고객 탭에서 확인해 주세요.";
        return toastError(null, `${n.name || "고객"}님 제공은 기록되지 않았어요. \n${why}`);
      }
      if (!n.left.length) return toastInfo(`${who}${n.name ? `${n.name}님 제공을 ` : ""}먼저 기록했어요.`);
      return toastError(null, `${who}${n.name}님 제공을 먼저 기록해서, 내가 담은 ${josa(linesText(n.left), "은/는")} 들어가지 않았어요. \n이미 드렸으면 물품 교환에서 더해 주세요.`);
    }
    case "day":
      return toastInfo("날이 바뀌어 대기가 비워졌어요. \n어제 담던 것은 기록되지 않았어요. 드릴 고객은 다시 넣어 주세요.");
    case "price":
      return toastInfo(`담은 상품의 점수가 바뀌었어요: ${n.changes.map((c) => `${c.name} ${formatPoints(c.from)}점 → ${formatPoints(c.to)}점`).join(", ")}`);
  }
}

const unsureText = (name: string) => `${name}님 제공이 기록됐는지 아직 몰라요. \n창구에서 다시 눌러 확인해 주세요.`;

/** 한 고객의 제공을 기록하고 결과를 알린다. 그사이 다른 고객이나 화면으로 옮겼어도 된다. auto: 답을 못 받은 기록을 저절로 확인하는 것이라, 또 못 받아도 알리지 않는다. */
export async function recordNow(qc: QueryClient, sync: CounterSync, key: number, confirm: Confirm, auto = false): Promise<RecordOutcome> {
  const v = sync.visitor(key);
  const name = v?.info?.customer.name ?? "고객";
  /** 됐는지 모른다는 알림의 이름. 고객마다 하나만 두고, 알게 되면 거둔다. */
  const unsure = `record-${key}`;
  const wasUnsure = sync.job(key).unanswered;
  const r = await recordVisitor(sync, key, { confirm, post: (body) => postProvision(qc, body) });
  // 그사이 화면이 잠겼으면 기록은 되었어도 결과는 그 직원이 돌아온 뒤에 알린다.
  await turnOf(qc)?.mine();
  if (wasUnsure && !["unanswered", "door", "offline", "busy"].includes(r.type)) dismissToast(unsure);
  // 그사이 대기에서 사라졌으면 누가 끝냈는지 이미 알렸다(tell).
  if ((r.type === "asked" || r.type === "offline" || r.type === "note") && !sync.visitor(key)) return r;
  switch (r.type) {
    case "recorded":
      toastSuccess(`${r.name}님 제공을 기록했어요(${formatPoints(r.provision.total)}점).`);
      // 고친 비고가 저장되지 않은 것이라, 읽고 닫을 때까지 남는 오류 알림으로 알린다(오류로 꽉 차 있어도 뜬다).
      if (r.noteLost) toastError(null, "먼저 보낸 기록이 이미 남아 있어 고친 비고는 저장하지 못했어요. 비고는 처음 적은 대로예요. \n물품 교환에서 비고를 고칠 수 있어요.");
      break;
    case "asked":
      if (sync.job(key).ask?.kind === "limits") void qc.invalidateQueries({ queryKey: ["category-policies"] });
      if (sync.snapshot().active !== key) toastError(null, `${name}님은 확인할 것이 있어 아직 기록하지 않았어요. \n대기에서 눌러 확인해 주세요.`);
      else if (!sync.onScreen) toastError(null, `${name}님은 확인할 것이 있어 아직 기록하지 않았어요. \n창구에서 확인해 주세요.`);
      break;
    case "offline":
      toastError(null, `연결이 끊겨 ${name}님 제공을 아직 기록하지 않았어요. \n다시 연결되면 눌러 주세요.`);
      break;
    case "door":
      if (r.unsure) toastError(null, unsureText(name), unsure);
      else toastError(null, `${name}님 제공은 아직 기록하지 않았어요.`);
      break;
    case "unanswered":
      // 서버는 받아 기록했는데 답만 못 받았을 수 있다. 하지 못했다고 말하지 않는다.
      if (!auto) toastError(r.err instanceof ApiError && r.err.status > 0 ? r.err : null, unsureText(name), unsure);
      break;
    case "note":
      toastError(null, `그사이 다른 자리에서 ${name}님의 비고를 고쳐서 아직 기록하지 않았어요. \n비고를 확인하고 다시 기록해 주세요.`);
      break;
    case "error": {
      const ids = r.err instanceof ApiError && r.err.code === "PRODUCT_GONE" ? ((r.err.details?.productIds as number[] | undefined) ?? []) : [];
      const names = (v?.lines ?? []).filter((l) => l.productId !== null && ids.includes(l.productId)).map((l) => l.name);
      toastError(names.length ? null : r.err, names.length ? `지워진 상품이 있어요: ${names.join(", ")}. 빼고 다시 담아 주세요.` : undefined);
      break;
    }
    case "handled":
    case "busy":
  }
  return r;
}

/** 같은 고객을 다시 넣고, 정말 새로 들어갔을 때만 담았던 것을 도로 담는다(둘이 함께 눌러도 두 배가 되지 않게). */
export function putBack(sync: CounterSync, onDone: (key: number, existed: boolean) => void) {
  const { over } = sync.snapshot();
  if (!over) return;
  const { customerId, info, lifelove, note, lines } = over.visitor;
  const key = sync.addVisitor(customerId, {
    info,
    lifelove,
    done: (r) => {
      if (r?.status !== "applied" && r?.status !== "duplicate") return;
      if (!r.existed) {
        for (const l of lines) if (l.productId !== null) sync.addLine(key, { ...l, id: l.productId }, l.quantity);
        if (note) sync.setNote(key, note, "");
      }
      onDone(key, r.existed === true);
    },
  });
  sync.select(key);
}
