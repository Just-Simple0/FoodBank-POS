import { audit } from "./access.js";
import type { Pool } from "./db.js";
import { withTx } from "./db.js";

/**
 * 첫 책임자 계정(메인 PC에서 `pos create-manager`·`pos setup`). 이미 있는 계정이면 책임자·사용으로 바꾼다.
 * login은 normalizeLogin을 거친 값이어야 한다.
 */
export async function createManager(pool: Pool, login: string, name: string): Promise<number> {
  return withTx(pool, async (c) => {
    const { rows } = await c.query<{ id: number }>(
      `INSERT INTO users(tailscale_login, display_name, role, status, approved_at)
       VALUES ($1, $2, 'manager', 'active', now())
       ON CONFLICT (tailscale_login) DO UPDATE
         SET role = 'manager', status = 'active',
             display_name = COALESCE(NULLIF($2, ''), users.display_name),
             approved_at = COALESCE(users.approved_at, now())
       RETURNING id`,
      [login, name.trim()],
    );
    const userId = rows[0]!.id;
    await audit(c, "manager_created_cli", null, { user_id: userId });
    return userId;
  });
}
