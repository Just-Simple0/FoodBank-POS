import type { Queryable } from "./db.js";
import { countWaiting } from "./counter-store.js";
import { serverIdleMs } from "./pin-session.js";

/**
 * 업데이트하기 전에 보여 줄 것: 지금 쓰고 있는 PC와, 그 화면에 적다 만 것이 있는지.
 * 화면은 있는지 없는지만 내 상태(/api/me)를 물을 때 함께 알린다. 무엇을 적었는지는 오지 않는다.
 * 메모리에만 두고 DB나 기록에는 남기지 않는다. 앱을 다시 켜면 비고, 화면이 다시 물을 때까지 「모름」이다.
 */
export const SCREEN_HEADER = "x-pos-screen";
/** 화면은 1분(직원 고르기에서는 30초)마다 묻는다. 두 번 넘게 소식이 없으면 모르는 것으로 본다. */
export const SCREEN_FRESH_MS = 150_000;
/** 한 PC에서 기억하는 화면 수. 새로 고칠 때마다 번호가 바뀐다. */
const PER_DEVICE = 20;

interface Screen {
  userId: number | null;
  unsaved: boolean;
  at: number;
}

export class OpenScreens {
  private readonly devices = new Map<number, Map<string, Screen>>();

  /** header: `<화면 번호>;<적다 만 것이 있으면 1>`. 모양이 다르거나 없으면(옛 화면) 넘어간다. */
  note(deviceId: number, header: string | undefined, userId: number | null, at: Date): void {
    const m = /^([0-9a-z-]{8,40});([01])$/.exec(header ?? "");
    if (!m) return;
    const id = m[1]!;
    const unsaved = m[2] === "1";
    const screens = this.devices.get(deviceId) ?? new Map<string, Screen>();
    // 다시 넣어 맨 뒤로 보낸다. 넘치면 오래 소식이 없던 앞의 것부터 잊는다.
    screens.delete(id);
    // 잠겨 있고 치워 둔 것도 없는 화면은 쓰고 있는 것이 아니다.
    if (userId !== null || unsaved) screens.set(id, { userId, unsaved, at: at.getTime() });
    for (const old of [...screens.keys()].slice(0, Math.max(0, screens.size - PER_DEVICE))) screens.delete(old);
    if (screens.size) this.devices.set(deviceId, screens);
    else this.devices.delete(deviceId);
  }

  /** 이 PC의 화면들(소식이 끊긴 것과 except는 빼고). */
  of(deviceId: number, now: Date, except?: string): Screen[] {
    return [...(this.devices.get(deviceId) ?? [])].flatMap(([id, s]) => (id === except || now.getTime() - s.at > SCREEN_FRESH_MS ? [] : [s]));
  }
}

export interface PcInUse {
  pc: string;
  /** 쓰고 있는 직원. 잠겨 있으면 null. */
  staff: string | null;
  /** 적다 만 것이 있는지. 화면의 소식이 없으면 null(모름). */
  unsaved: boolean | null;
}

/**
 * 지금 쓰고 있는 PC들과 창구에서 기다리는 고객 수.
 * 쓰고 있는 PC는 열린 PIN 세션으로 보고, 잠겨 있어도 적다 만 화면이 치워져 있으면 함께 넣는다.
 * asking: 묻고 있는 그 세션과 화면. 스스로 아는 것이라 뺀다(같은 세션의 다른 탭에 적다 만 것이 있을 때만 넣는다).
 */
export async function beforeUpdate(db: Queryable, screens: OpenScreens, now: Date, asking: { sessionId: number; screen?: string | undefined }): Promise<{ pcs: PcInUse[]; waiting: number }> {
  const { rows } = await db.query<{ device_id: number; pc: string; session_id: number | null; user_id: number | null; staff: string | null; role: "staff" | "manager"; last_active_at: Date }>(
    `SELECT d.id AS device_id, d.name AS pc, s.id AS session_id, u.id AS user_id, COALESCE(NULLIF(u.display_name, ''), '이름 없음') AS staff, u.role, s.last_active_at
       FROM devices d LEFT JOIN pin_sessions s ON s.device_id = d.id AND s.ended_at IS NULL LEFT JOIN users u ON u.id = s.user_id
      WHERE d.status = 'active' ORDER BY d.kind <> 'main', d.name, s.id`,
  );
  const pcs: PcInUse[] = [];
  for (const device of new Set(rows.map((r) => r.device_id))) {
    const here = rows.filter((r) => r.device_id === device);
    const open = here.filter((r) => r.session_id !== null && now.getTime() - new Date(r.last_active_at).getTime() <= serverIdleMs(r.role));
    const seen = screens.of(device, now, asking.screen);
    for (const r of open) {
      const mine = seen.filter((s) => s.userId === r.user_id);
      const unsaved = mine.length ? mine.some((s) => s.unsaved) : null;
      if (r.session_id === asking.sessionId && !unsaved) continue;
      pcs.push({ pc: r.pc, staff: r.staff, unsaved });
    }
    if (seen.some((s) => s.unsaved && !open.some((r) => r.user_id === s.userId))) pcs.push({ pc: here[0]!.pc, staff: null, unsaved: true });
  }
  return { pcs, waiting: await countWaiting(db, now) };
}
