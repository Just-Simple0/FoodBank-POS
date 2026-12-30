import crypto from "node:crypto";
import type { ServerResponse } from "node:http";
import type { Socket } from "node:net";
import type { Pool } from "./db.js";
import { CounterPresence } from "./counter-store.js";
import { DeviceTokens } from "./device-key.js";
import { HttpError } from "./errors.js";
import { OpenScreens } from "./open-screens.js";
import { Turn } from "./turn.js";

/** 등록 링크와 번호를 쓸 수 있는 시간. */
export const INVITE_TTL_MS = 10 * 60_000;
/**
 * 번호가 살아 있는 동안 틀린 번호가 이만큼 오면 그 번호는 못 쓰게 한다(링크는 된다). 누가 틀렸는지 알 수 없으므로 살아 있는 번호 모두에 센다.
 * 그래서 짐작으로 맞힐 확률은 많아야 (살아 있던 번호 수 × 이 횟수 ÷ 1억)이다.
 */
export const CODE_MAX_FAILS = 10;
/** 기기 하나가 새 세션을 받을 수 있는 횟수(보통은 한 시간에 한 번). */
const DEVICE_RENEW_MAX = 60;
const DEVICE_RENEW_WINDOW_MS = 10 * 60_000;
/** 기기 하나에서 1분에 확인하는 PIN. 사람이 넣는 것보다 훨씬 많다. */
const PIN_CHECKS_MAX = 30;
const PIN_CHECKS_WINDOW_MS = 60_000;
/** 모르는 키나 링크가 왔을 때 DB를 다시 읽어 보는 가장 짧은 간격. */
const RELOAD_MS = 10_000;
/** 하는 중이거나 차례를 기다리는 엑셀 올리기. */
export const IMPORTS_MAX = 4;

/** 처리 중인 요청 하나. */
export interface LiveRequest {
  socket: Socket;
  /** 이 요청을 보낸 직원. 아직 확인하지 않았거나 고르지 않았으면 null. */
  userId: number | null;
}

/**
 * 아는 값(등록된 키, 쓸 수 있는 링크)의 모음. 모르는 값은 DB에 묻지 않고 돌려보내,
 * 아무나 마구 보내도 등록된 PC가 쓸 DB 연결을 빼앗지 못한다. 전체 횟수 제한을 두지 않아도 되므로 남의 사용을 막는 데 쓸 수도 없다.
 * 때가 지난 값도 모르는 값이다. 여기 있다고 통과는 아니다. 정말 쓸 수 있는지는 늘 DB에서 다시 본다.
 */
class KnownValues {
  /** 값 → 못 쓰게 되는 때(밀리초). 때가 없으면 Infinity. */
  private readonly known = new Map<string, number>();
  private loadedAt = Number.NEGATIVE_INFINITY;
  private loading: Promise<void> | null = null;

  constructor(
    private readonly now: () => Date,
    private readonly load: () => Promise<{ v: string; until?: Date }[]>,
  ) {}

  private knows(value: string): boolean {
    return (this.known.get(value) ?? 0) > this.now().getTime();
  }

  async has(value: string): Promise<boolean> {
    if (this.knows(value)) return true;
    if (!this.loading) {
      if (performance.now() - this.loadedAt < RELOAD_MS) return false;
      this.loading = this.load()
        .then((all) => {
          for (const [v, until] of this.known) if (until <= this.now().getTime()) this.known.delete(v);
          for (const { v, until } of all) this.add(v, until);
          this.loadedAt = performance.now();
        })
        .finally(() => (this.loading = null));
    }
    await this.loading;
    return this.knows(value);
  }

  add(value: string, until?: Date): void {
    this.known.set(value, until ? until.getTime() : Infinity);
  }

  delete(value: string): void {
    this.known.delete(value);
  }
}

/**
 * 로컬 포트와 바깥 포트가 함께 쓰는 접속 상태. 프로세스에 하나만 둔다.
 * 책임자가 메인 PC(로컬 포트)에서 중지한 기기를 바깥 포트에서 바로 끊어야 하기 때문이다.
 */
export class AccessHub {
  readonly tokens: DeviceTokens;
  /**
   * 다른 PC가 여는 앱 주소(https://…, 끝 빗금 없음). 아직 모르거나 닫혀 있으면 null이고, 그동안 바깥 포트는 아무 요청도 받지 않는다.
   * 도는 중에 Tailscale의 이름이 바뀌면 public-access.ts가 바꿔 넣는다. 요청마다 다시 읽어야 한다.
   */
  publicOrigin: string | null;
  /** 앱 주소가 없을 때 책임자가 할 일(public-access.ts가 적는다). 등록 링크를 만들려 하면 알려 준다. */
  noAddress = "다른 PC에서 여는 앱 주소가 아직 없어요. 메인 PC의 관리자 권한 PowerShell에서 pos prepare를 하세요.";
  readonly now: () => Date;
  readonly keys: KnownValues;
  readonly links: KnownValues;
  /** 창구에서 누가 어느 고객을 열었는지. 메인 PC와 등록한 PC가 서로 보여야 하므로 여기에 하나만 둔다. */
  readonly presence = new CounterPresence();
  /** 열려 있는 화면마다 적다 만 것이 있는지. 책임자가 업데이트하기 전에 본다. */
  readonly screens = new OpenScreens();
  /** 엑셀 올리기(고객·상품, 미리 보기와 반영). 줄이 많으면 서버를 오래 붙잡으므로 두 포트를 통틀어 한 번에 하나만 한다. */
  readonly imports = new Turn(IMPORTS_MAX, () => new HttpError(429, "IMPORT_BUSY", "다른 엑셀을 올리는 중이에요. 잠시 뒤 다시 해 보세요."));
  /** 살아 있는 등록 번호 → 링크. 번호는 경우의 수가 적어 해시도 DB에 두지 않는다(다시 시작하면 번호는 못 쓰고 링크는 된다). */
  private readonly codes = new Map<string, { inviteId: number; expiresAt: number; fails: number }>();
  private readonly renews = new Map<number, number[]>();
  private readonly pinChecks = new Map<number, { turn: Turn; times: number[] }>();
  /** 처리 중인 요청(내려받기 등)이 쓰는 연결. 기기마다. 메인 PC의 것도. */
  private readonly live = new Map<number, Set<LiveRequest>>();
  /** cutUser를 부른 횟수. */
  userCuts = 0;
  private readonly log: (msg: string) => void;

  constructor(pool: Pool, opts: { publicOrigin?: string | null; now?: () => Date; log?: (msg: string) => void } = {}) {
    this.publicOrigin = opts.publicOrigin ?? null;
    this.now = opts.now ?? (() => new Date());
    this.log = opts.log ?? (() => undefined);
    this.tokens = new DeviceTokens(this.now);
    this.keys = new KnownValues(this.now, async () => {
      const { rows } = await pool.query<{ v: string }>("SELECT key_id AS v FROM devices WHERE key_id IS NOT NULL");
      return rows;
    });
    this.links = new KnownValues(this.now, async () => {
      const { rows } = await pool.query<{ v: string; until: Date }>(
        "SELECT token_hash AS v, expires_at AS until FROM device_invites WHERE used_at IS NULL AND cancelled_at IS NULL AND expires_at > $1",
        [this.now()],
      );
      return rows;
    });
  }

  /** 새 등록 번호(8자리). 살아 있는 다른 번호와 겹치지 않는다. */
  newCode(inviteId: number, expiresAt: Date): string {
    const now = this.now().getTime();
    for (const [c, v] of this.codes) if (v.expiresAt <= now) this.codes.delete(c);
    let code: string;
    do code = String(crypto.randomInt(0, 100_000_000)).padStart(8, "0");
    while (this.codes.has(code));
    this.codes.set(code, { inviteId, expiresAt: expiresAt.getTime(), fails: 0 });
    return code;
  }

  /** 링크를 썼거나 취소했으면 번호도 못 쓰게. */
  dropCode(inviteId: number): void {
    for (const [c, v] of this.codes) if (v.inviteId === inviteId) this.codes.delete(c);
  }

  /** 이 링크의 번호를 지금 넣을 수 있는지. 많이 틀렸거나 앱을 다시 시작했으면 링크만 된다. */
  codeUsable(inviteId: number): boolean {
    const now = this.now().getTime();
    return [...this.codes.values()].some((v) => v.inviteId === inviteId && v.expiresAt > now);
  }

  /**
   * 번호에 맞는 링크. 틀리면 센다(기다리는 곳이 없어, 한꺼번에 많이 보내도 횟수를 넘겨 맞혀 볼 수 없다).
   * 틀림·만료·이미 씀·취소·막힘을 구별하지 않고 모두 null.
   */
  tryCode(code: string): number | null {
    const now = this.now().getTime();
    const hit = this.codes.get(code);
    if (hit && hit.expiresAt > now) return hit.inviteId;
    for (const [c, v] of this.codes) {
      if (v.expiresAt > now && ++v.fails < CODE_MAX_FAILS) continue;
      this.codes.delete(c);
      if (v.expiresAt > now) this.log(`틀린 등록 번호가 ${CODE_MAX_FAILS}번 와서 기다리던 번호 하나를 막았어요(등록 링크는 그대로 돼요).`);
    }
    return null;
  }

  /** 이 기기가 새 세션을 받아도 되는지(기기마다 따로 센다). */
  allowRenew(deviceId: number): boolean {
    const now = this.now().getTime();
    const recent = (this.renews.get(deviceId) ?? []).filter((t) => t > now - DEVICE_RENEW_WINDOW_MS);
    if (recent.length >= DEVICE_RENEW_MAX) return false;
    recent.push(now);
    this.renews.set(deviceId, recent);
    return true;
  }

  /** PIN 확인은 일부러 느리다(pin.ts). 한 기기에서 몰아 보내도 다른 기기가 느려지지 않게, 기기마다 하나씩 차례로 하고 1분에 할 수 있는 수를 둔다. */
  async pinCheck<T>(deviceId: number, fn: () => Promise<T>): Promise<T> {
    const tooMany = () => new HttpError(429, "TOO_MANY", "PIN을 너무 많이 넣었어요. 1분 뒤 다시 해 보세요.");
    let d = this.pinChecks.get(deviceId);
    if (!d) this.pinChecks.set(deviceId, (d = { turn: new Turn(PIN_CHECKS_MAX, tooMany), times: [] }));
    const now = this.now().getTime();
    d.times = d.times.filter((t) => t > now - PIN_CHECKS_WINDOW_MS);
    if (d.times.length >= PIN_CHECKS_MAX) throw tooMany();
    d.times.push(now);
    return d.turn.run(fn);
  }

  /** 이 기기의 요청이 쓰는 연결을 적어 둔다. 답이 끝나거나 끊기면 지운다. 직원은 PIN 세션을 확인한 뒤에 적는다(gate.ts). */
  track(deviceId: number, socket: Socket, res: Pick<ServerResponse, "once">): LiveRequest {
    let set = this.live.get(deviceId);
    if (!set) this.live.set(deviceId, (set = new Set()));
    const use: LiveRequest = { socket, userId: null };
    set.add(use);
    res.once("close", () => {
      set.delete(use);
      if (!set.size && this.live.get(deviceId) === set) this.live.delete(deviceId);
    });
    return use;
  }

  /** 이 기기의 처리 중인 요청을 바로 끊는다. */
  cut(deviceId: number): void {
    for (const r of [...(this.live.get(deviceId) ?? [])]) r.socket.destroy();
  }

  /** 이 직원의 처리 중인 요청을 어느 PC에서든 바로 끊는다. 세션을 끝낸 뒤에 부른다. except: 지금 답하고 있는 요청의 연결. */
  cutUser(userId: number, except: Socket): void {
    this.userCuts++;
    for (const r of [...this.live.values()].flatMap((set) => [...set])) if (r.userId === userId && r.socket !== except) r.socket.destroy();
  }
}
