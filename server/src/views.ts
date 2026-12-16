import type { DeviceRow } from "./access.js";

export function deviceView(d: DeviceRow, currentId?: number) {
  return {
    id: d.id,
    name: d.node_name,
    os: d.os,
    status: d.status,
    firstSeen: d.first_seen,
    lastSeen: d.last_seen,
    revokedAt: d.revoked_at,
    blocked: d.blocked,
    current: currentId === undefined ? undefined : d.id === currentId,
  };
}
