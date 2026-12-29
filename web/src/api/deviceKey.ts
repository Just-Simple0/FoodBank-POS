import { ApiError } from "./http";

/**
 * 이 브라우저가 등록된 PC임을 보이는 키(설계 2장). 개인 키는 꺼낼 수 없게(extractable: false) 만들어 IndexedDB에 둔다.
 * 서명하는 글과 모양은 서버의 device-key.ts와 글자까지 같아야 한다.
 */
export interface DeviceKey {
  keys: CryptoKeyPair;
  /** 공개 키(SPKI, base64url). */
  publicKey: string;
  /** 공개 키의 sha256(base64url). 서버가 이 PC를 찾는 이름. */
  keyId: string;
}

const DB = "foodbank-pos";
const STORE = "device";
const SLOT = "key";

const noStore = () =>
  new ApiError(0, "KEY_STORE", "이 브라우저에 PC 등록을 저장하거나 읽지 못했어요. 새로 고쳐 보고, 그래도 안 되면 시크릿 창이 아닌 크롬이나 엣지에서 열어 주세요.");

async function withStore<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  try {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    try {
      return await new Promise<T>((resolve, reject) => {
        // 등록 요청보다 먼저 디스크에 남아야 한다. 등록은 됐는데 키가 없으면 다시 등록해야 한다.
        const tx = db.transaction(STORE, mode, { durability: "strict" });
        const r = run(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(r.result);
        tx.onabort = tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  } catch {
    throw noStore();
  }
}

export const readDeviceKey = async (): Promise<DeviceKey | null> => (await withStore<DeviceKey | undefined>("readonly", (s) => s.get(SLOT))) ?? null;
export const deleteDeviceKey = () => withStore("readwrite", (s) => s.delete(SLOT));

const base64url = (b: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(b)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

/** 새 키를 만들어 저장까지 한다. */
export async function createDeviceKey(): Promise<DeviceKey> {
  let key: DeviceKey;
  try {
    const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const spki = await crypto.subtle.exportKey("spki", keys.publicKey);
    key = { keys, publicKey: base64url(spki), keyId: base64url(await crypto.subtle.digest("SHA-256", spki)) };
  } catch {
    throw noStore();
  }
  await withStore("readwrite", (s) => s.put(key, SLOT));
  return key;
}

export async function signChallenge(key: DeviceKey, purpose: "session" | "register", challenge: string): Promise<string> {
  const text = new TextEncoder().encode(`foodbank-pos:${purpose}:${challenge}`);
  return base64url(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key.keys.privateKey, text));
}
