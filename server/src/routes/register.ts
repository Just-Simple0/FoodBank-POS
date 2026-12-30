import express, { Router } from "express";
import { z } from "zod";
import type { AccessHub } from "../access-hub.js";
import { cookieNames, readCookie, setDeviceCookie } from "../cookies.js";
import { usableDevice } from "../access.js";
import { CHALLENGE_TTL_MS, readPublicKey, verifyProof } from "../device-key.js";
import { alreadyRegistered, deviceByKey, inviteInvalid, registerDevice } from "../device-store.js";
import type { Pool } from "../db.js";
import { HttpError } from "../errors.js";
import { tokenHash } from "../pin.js";
import { describeUserAgent, isInAppBrowser } from "../user-agent.js";

const challenge = z.string().min(1).max(200);
const signature = z.string().length(86);
const sessionBody = z.object({ keyId: z.string().length(43), challenge, signature });
const registerBody = z
  .object({
    /** 등록 링크의 # 뒤. */
    token: z.string().max(100).optional(),
    /** 등록 번호 8자리. 띄어 쓰거나 하이픈을 넣어도 된다. */
    code: z.string().max(20).optional(),
    publicKey: z.string().max(200),
    challenge,
    signature,
  })
  .refine((b) => (b.token === undefined) !== (b.code === undefined), "token과 code 가운데 하나만 보내세요.");

const badChallenge = () => new HttpError(409, "BAD_CHALLENGE", "시간이 지났어요. 다시 해 보세요.");

/**
 * 바깥 포트에서 등록 안 된 브라우저가 부를 수 있는 단 세 곳: 문제 받기, 등록된 PC의 새 기기 세션, PC 등록.
 * newWeb: 「끝나면 모든 PC 자동 새로고침」을 켠 업데이트 뒤면 지금 화면의 빌드 파일들. 내 상태를 물을 수 없는 등록·중지 화면이 이것으로 새로 고친다.
 * 누구나 부를 수 있으므로 본문을 작게 막고, 모르는 키·토큰·번호는 DB에 묻지 않고 돌려보낸다(access-hub.ts).
 */
export function registerRouter(pool: Pool, hub: AccessHub, now: () => Date, newWeb: () => string[] | undefined = () => undefined): Router {
  const r = Router();
  const small = express.json({ limit: "4kb" });

  // 서명할 한 번짜리 문제. 아무것도 적어 두지 않으므로 얼마든지 내준다.
  r.post("/device/challenge", small, (_req, res) => {
    res.json({ challenge: hub.tokens.newChallenge(), expiresInSec: CHALLENGE_TTL_MS / 1000, web: newWeb() });
  });

  // 등록된 PC가 문제에 서명하고 한 시간짜리 기기 세션 쿠키를 받는다.
  r.post("/device/session", small, async (req, res) => {
    const body = sessionBody.parse(req.body);
    if (!hub.tokens.challengeOk(body.challenge)) throw badChallenge();
    // 모르는 키와 틀린 서명은 같은 답. 삭제한 PC도 키가 비어 있어 여기로 온다.
    const unknown = () => new HttpError(401, "NOT_REGISTERED", "등록 안 된 PC예요.");
    if (!(await hub.keys.has(body.keyId))) throw unknown();
    const d = await deviceByKey(pool, body.keyId);
    if (!d || !verifyProof(d.public_key, "session", body.challenge, body.signature)) throw unknown();
    if (!hub.tokens.spendChallenge(body.challenge)) throw badChallenge();
    if (!hub.allowRenew(d.id)) throw new HttpError(429, "TOO_MANY", "잠시 뒤 다시 해 보세요.");
    // 여기부터는 정말 그 PC다. 들어올 책임자가 남지 않은 PC도 같은 안내로.
    if (d.status !== "active" || !d.usable) throw new HttpError(403, "DEVICE_SUSPENDED", "책임자가 사용을 멈춘 PC예요.");
    setDeviceCookie(res, hub.tokens.deviceCookie(d.id, d.session_epoch));
    res.json({ ok: true });
  });

  // PC 등록: 링크의 토큰이나 번호 + 방금 만든 공개 키 + 그 키로 한 서명. 성공하면 바로 기기 세션까지 준다.
  r.post("/register", small, async (req, res) => {
    const body = registerBody.parse(req.body);
    // 여기서 걸리는 것들은 링크를 쓰지 않는다.
    if (isInAppBrowser(req.get("user-agent"))) {
      throw new HttpError(409, "IN_APP_BROWSER", "앱 안에서 열린 화면이에요. 크롬이나 엣지로 열어 주세요.");
    }
    const cookie = readCookie(req, cookieNames.device);
    const session = cookie ? hub.tokens.readDeviceCookie(cookie) : null;
    if (session && (await usableDevice(pool, session.deviceId, session.epoch))) throw alreadyRegistered();

    // 문제와 서명을 먼저 본다. 맞게 서명한 요청만 틀린 번호로 센다.
    if (!hub.tokens.challengeOk(body.challenge)) throw badChallenge();
    const key = readPublicKey(body.publicKey);
    if (!key || !verifyProof(key.spki, "register", body.challenge, body.signature)) {
      throw new HttpError(400, "BAD_KEY", "이 브라우저에서 등록하지 못했어요. 새로 고친 뒤 다시 해 보세요.");
    }

    let invite: { tokenHash: string } | { id: number };
    if (body.code !== undefined) {
      const hit = hub.tryCode(body.code.replace(/[\s-]/g, ""));
      if (hit === null) throw inviteInvalid();
      invite = { id: hit };
    } else {
      const hash = tokenHash(body.token!);
      if (!(await hub.links.has(hash))) throw inviteInvalid();
      invite = { tokenHash: hash };
    }
    if (!hub.tokens.spendChallenge(body.challenge)) throw badChallenge();
    const d = await registerDevice(pool, hub, invite, { ...key, ...describeUserAgent(req.get("user-agent")) }, now());
    setDeviceCookie(res, hub.tokens.deviceCookie(d.id, d.session_epoch));
    res.status(201).json({ device: { id: d.id, kind: d.kind, name: d.name } });
  });

  return r;
}
