import { audit, notify } from "./access.js";
import type { Pool } from "./db.js";
import { withTx } from "./db.js";
import { migrate, newerDbProblem } from "./migrate.js";
import { endPinSessions } from "./pin-session.js";

/**
 * 백업을 되살린 직후, 앱을 켜기 전에(pos after-restore). 되살린 DB는 백업한 때로 돌아가 있어 그 뒤에 삭제하거나 중지한 PC와 직원이 다시 들어 있다.
 * 구조를 이 버전에 맞추고, 메인 PC 말고 모든 PC를 중지하고, 등록 링크와 열린 세션을 끝낸 뒤 책임자에게 확인하라고 알린다.
 * 직원은 누가 그만두었는지 알 수 없어 그대로 두고, 알림에서 확인하게 한다. 여러 번 해도 된다.
 */
export async function afterRestore(pool: Pool, now: Date, migrationsDir?: string): Promise<{ migrated: string[]; stopped: number }> {
  const newer = await newerDbProblem(pool, migrationsDir);
  if (newer) throw new Error(newer);
  const migrated = await migrate(pool, migrationsDir);
  const stopped = await withTx(pool, async (c) => {
    // 이미 중지돼 있던 PC도 판을 올려, 백업 전에 받아 둔 기기 세션이 통하지 않게 한다. 누가 언제 중지했는지는 그대로 둔다.
    await c.query("UPDATE devices SET session_epoch = session_epoch + 1 WHERE kind <> 'main' AND status = 'suspended'");
    const { rowCount } = await c.query(
      "UPDATE devices SET status = 'suspended', stopped_by = NULL, stopped_at = $1, session_epoch = session_epoch + 1 WHERE kind <> 'main' AND status = 'active'",
      [now],
    );
    await c.query("UPDATE device_invites SET cancelled_at = $1 WHERE used_at IS NULL AND cancelled_at IS NULL", [now]);
    await endPinSessions(c, {}, "access_changed", now);
    const devices = rowCount ?? 0;
    await audit(c, "db_restored", null, { devices });
    // 되살린 DB에 지난번 되살리기의 알림이 열린 채 있으면 새것 하나만 남긴다.
    await c.query("UPDATE notifications SET resolved_at = $1 WHERE kind = 'db_restored' AND resolved_at IS NULL", [now]);
    await notify(c, "db_restored", { devices });
    return devices;
  });
  return { migrated, stopped };
}
