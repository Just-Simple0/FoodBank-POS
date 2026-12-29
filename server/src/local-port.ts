import type { Server } from "node:net";
import { notify } from "./access.js";
import type { Pool } from "./db.js";

/**
 * 메인 PC 전용 포트의 IPv6 자리([::1]). 앱은 127.0.0.1로 열지만, localhost는 브라우저에 따라 [::1]로도 간다.
 * 비워 두면 이 PC의 다른 프로그램이 그 자리에서 앱인 척할 수 있어 함께 잡는다.
 * opened: 잡음, none: 이 PC에 IPv6가 없음(그러면 아무도 못 쓴다), taken: 다른 프로그램이 쓰고 있음.
 */
export async function listenIpv6(listen: () => Promise<Server>): Promise<{ state: "opened"; server: Server } | { state: "none" | "taken" }> {
  try {
    return { state: "opened", server: await listen() };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return { state: code === "EADDRNOTAVAIL" || code === "EAFNOSUPPORT" ? "none" : "taken" };
  }
}

/** [::1] 자리를 남이 쓰고 있으면 책임자 알림을 하나만 남기고, 다시 잡았으면 닫는다. */
export async function syncLocalPortNotice(pool: Pool, taken: boolean, port: number): Promise<void> {
  if (!taken) {
    await pool.query("UPDATE notifications SET resolved_at = now() WHERE kind = 'local_port_taken' AND resolved_at IS NULL");
    return;
  }
  const { rows } = await pool.query("SELECT 1 FROM notifications WHERE kind = 'local_port_taken' AND resolved_at IS NULL LIMIT 1");
  if (!rows.length) await notify(pool, "local_port_taken", { port });
}
