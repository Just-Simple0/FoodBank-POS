import { mainDevice } from "../../src/access.js";
import { cookieNames } from "../../src/cookies.js";
import type { Pool } from "../../src/db.js";
import { newSessionToken, tokenHash } from "../../src/pin.js";

/**
 * 이 직원이 메인 PC에서 PIN을 넣고 들어온 것처럼 세션을 만들고, 요청에 붙일 Cookie 값을 돌려준다.
 * 접속 자체를 보는 시험(access.test.ts, pin.test.ts)이 아니면 이것으로 들어온다. 앱은 createApp({ origin: "local" })이어야 한다.
 */
export async function signIn(pool: Pool, login: string): Promise<string> {
  const device = await mainDevice(pool);
  const { rows } = await pool.query<{ id: number }>("UPDATE users SET pin_hash = COALESCE(pin_hash, 'fake') WHERE tailscale_login = $1 RETURNING id", [login]);
  const token = newSessionToken();
  // 시험의 시각은 실제 시각과 다르다. 손대지 않아 잠기는 일이 없게 먼 훗날로 둔다.
  await pool.query("INSERT INTO pin_sessions(token_hash, user_id, device_id, last_active_at) VALUES ($1, $2, $3, '2100-01-01')", [tokenHash(token), rows[0]!.id, device.id]);
  return `${cookieNames.pin.local}=${token}`;
}
