import { createPool } from "../db.js";
import { accountKind, createManager, managerPins, registerSharedAccount, setFirstPin } from "../manager.js";
import { migrate } from "../migrate.js";
import type { AppDb } from "./installer-steps.js";

/** 설치 마법사의 도우미가 쓰는 앱 DB. 다 쓰면 close. */
export function openAppDb(url: string): AppDb {
  // 쉬는 연결이 끊긴 것은 다음 요청에서 드러난다. 창이 없어 적을 곳도 없다.
  const pool = createPool(url, () => undefined);
  return {
    migrate: () => migrate(pool),
    createManager: (login, name) => createManager(pool, login, name),
    setFirstPin: (login, pin) => setFirstPin(pool, login, pin),
    registerShared: (login) => registerSharedAccount(pool, login),
    accountKind: (login) => accountKind(pool, login),
    hasManager: async () => (await managerPins(pool)).length > 0,
    close: () => pool.end(),
  };
}
