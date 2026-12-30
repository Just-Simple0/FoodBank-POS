import type { Role } from "./me";
import { api, ApiError, connectionLost, limited, send } from "./client";
import { counted, errorOf } from "./http";

/** 열 수 있는지 묻고 파일의 주소를 받는다. 기기 세션이 끝났으면 여기서 새로 받아, 바로 이어서 여는 새 탭이 막히지 않는다. */
export const manualUrl = (book: Role): Promise<string> => limited((signal) => api.get<{ url: string }>(`/api/manuals/${book}`, signal)).then((r) => r.url);

export const downloadManual = (book: Role): Promise<{ blob: Blob; filename: string }> =>
  counted("reads", async () => {
    const res = await send(`/api/manuals/${book}.pdf`, { method: "GET", headers: { Accept: "application/pdf, application/json" } });
    if (!res.ok) throw await errorOf(res);
    let blob: Blob;
    try {
      blob = await res.blob();
    } catch {
      connectionLost();
      throw new ApiError(0, "MANUAL_INTERRUPTED", "설명서를 받는 중에 끊겼어요. 다시 해 보세요.");
    }
    const m = /filename\*=UTF-8''([^;]+)/.exec(res.headers.get("Content-Disposition") ?? "");
    return { blob, filename: m ? decodeURIComponent(m[1]!) : `foodbank-pos-manual-${book}.pdf` };
  });
