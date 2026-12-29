import { Router } from "express";
import { z } from "zod";
import type { Pool } from "../db.js";
import {
  cancelInvite,
  createInvite,
  deleteDevice,
  getInvite,
  listDevices,
  listInvites,
  resumeDevice,
  suspendDevice,
  updateDevice,
} from "../device-store.js";
import { requireAccess, requireManager, type AccessDeps } from "../gate.js";
import { idParam, list, rowId } from "../input.js";
import type { PublicAddress } from "../public-access.js";
import { text } from "../text.js";

const name = text().pipe(
  z
    .string()
    .transform((s) => s.replace(/\s+/g, " ").trim())
    .pipe(z.string().min(1, "이름을 적으세요.").max(40, "이름은 40자까지예요.")),
);
const managerIds = list(rowId, 1, 50);
const inviteBody = z.discriminatedUnion("kind", [z.object({ kind: z.literal("shared"), name }), z.object({ kind: z.literal("managers"), name, managerIds })]);
/** 이미 있는 PC를 다시 등록. 이름과 쓰는 사람은 그 PC의 것 그대로라 따로 받지 않는다. */
const reregisterBody = z.strictObject({ deviceId: rowId });
const patchBody = z
  .object({ name: name.optional(), kind: z.enum(["shared", "managers"]).optional(), managerIds: managerIds.optional(), was: z.object({ kind: z.enum(["shared", "managers"]), managerIds: z.array(rowId).max(100) }).optional() })
  .refine((b) => b.name !== undefined || b.kind !== undefined || b.managerIds !== undefined, "바꿀 것이 필요해요.")
  .refine((b) => !(b.kind === "shared" && b.managerIds) && !(b.kind === "managers" && !b.managerIds), "책임자만 쓰는 PC면 책임자를 한 명 이상 고르세요.");

/** 책임자의 PC 관리: 등록 링크(다시 등록 포함), 목록, 이름과 쓰는 사람 바꾸기, 중지·재연결·삭제, 다른 PC가 여는 주소. */
export function adminDevicesRouter(pool: Pool, deps: AccessDeps, now: () => Date, publicAddress?: () => PublicAddress): Router {
  const r = Router();
  const { hub } = deps;
  r.use(requireAccess(deps), requireManager());
  const one = async (id: number, currentId: number) => (await listDevices(pool, currentId, now(), id))[0];

  // 기다리는 등록 링크도 함께 준다. 링크부터 읽는다: 그사이 등록돼도 어느 쪽에도 없는 때가 생기지 않는다(둘 다 있으면 화면이 PC만 보인다).
  r.get("/devices", async (req, res) => {
    const invites = await listInvites(pool, hub, now());
    res.json({ devices: await listDevices(pool, req.access!.device.id, now()), invites });
  });

  r.patch("/devices/:id", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const ended = await updateDevice(pool, hub, req.access!, id, patchBody.parse(req.body), now());
    res.json({ device: await one(id, req.access!.device.id), ended });
  });

  r.post("/devices/:id/suspend", async (req, res) => {
    const { id } = idParam.parse(req.params);
    await suspendDevice(pool, hub, req.access!, id, now());
    res.json({ device: await one(id, req.access!.device.id) });
  });

  r.post("/devices/:id/resume", async (req, res) => {
    const { id } = idParam.parse(req.params);
    await resumeDevice(pool, req.access!, id, now());
    res.json({ device: await one(id, req.access!.device.id) });
  });

  r.post("/devices/:id/delete", async (req, res) => {
    const { id } = idParam.parse(req.params);
    await deleteDevice(pool, hub, req.access!, id, now());
    res.json({ ok: true });
  });

  // 다른 PC가 여는 주소와 그 상태. 여기서는 보기만 한다(열고 닫는 것은 메인 PC의 설정).
  r.get("/public-address", (_req, res) => {
    const url = hub.publicOrigin;
    res.json(publicAddress?.() ?? ({ state: url ? "on" : "off", url, changedAt: null } satisfies PublicAddress));
  });

  // 링크와 번호는 만들 때 이 응답에서 한 번만 보인다.
  r.post("/device-invites", async (req, res) => {
    const again = !!req.body && typeof req.body === "object" && "deviceId" in req.body;
    const b = again ? reregisterBody.parse(req.body) : { managerIds: [], ...inviteBody.parse(req.body) };
    res.status(201).json(await createInvite(pool, hub, req.access!, b, now()));
  });

  r.get("/device-invites", async (_req, res) => {
    res.json({ invites: await listInvites(pool, hub, now()) });
  });

  r.get("/device-invites/:id", async (req, res) => {
    res.json({ invite: await getInvite(pool, hub, idParam.parse(req.params).id, now()) });
  });

  r.post("/device-invites/:id/cancel", async (req, res) => {
    await cancelInvite(pool, hub, req.access!, idParam.parse(req.params).id, now());
    res.json({ ok: true });
  });

  return r;
}
