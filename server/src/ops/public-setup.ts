import { defaultPublicPort, PUBLIC_ACCESS_DEFAULT } from "../config.js";
import { funnelConsentUrl } from "../tailscale/funnel.js";
import type { TailscaleExec } from "../tailscale/self.js";
import { isYes, readState, settle } from "./main-pc.js";

/**
 * 다른 PC에서 쓸 앱 주소를 여는 일의 설치 쪽: 관리 콘솔의 허용, 설정 파일의 PUBLIC_ACCESS, 주소가 답하는지 보기.
 * Funnel을 실제로 켜고 지키는 것은 도는 앱이다(public-access.ts). 여기서 부르는 켜는 명령은 허용 링크를 얻으려는 것뿐이고, 허용하기 전에 끈다.
 */

export const LEFT_FUNNEL = "Tailscale 관리 콘솔에서 Funnel 허용하기(관리자 권한 PowerShell에서 pos prepare)";
export const LEFT_ADDRESS = "다른 PC의 앱 주소가 아직 답하지 않아요. 처음 여는 이름은 10분쯤 걸릴 수 있어요. 조금 뒤 다른 PC에서 열어 보세요.";

/** 설정 파일의 값. 앱(config.ts)과 같게 읽는다. */
export function publicSettings(env: Record<string, string | undefined>): { access: boolean; publicPort: number; appPort: number } {
  const port = (v: string | undefined, fallback: number) => {
    const n = Number(v?.trim() || fallback);
    return Number.isInteger(n) && n > 0 && n < 65536 ? n : fallback;
  };
  const raw = env.PUBLIC_ACCESS?.trim().toLowerCase();
  const appPort = port(env.PORT, 3000);
  return { access: raw ? raw === "on" : PUBLIC_ACCESS_DEFAULT, publicPort: port(env.PUBLIC_PORT, defaultPublicPort(appPort)), appPort };
}

/** 메인 PC에서 여는 주소. localhost는 브라우저에 따라 [::1]로도 가므로 앱이 듣는 주소를 그대로 적는다. */
export const localUrl = (appPort: number) => `http://127.0.0.1:${appPort}/`;

/** 이 주소에서 답하는 것이 우리 앱의 바깥 포트인지(등록 안 된 요청에 늘 하는 답으로 안다). */
export async function publicAnswers(url: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    // 첫 연결에서 인증서를 받느라 오래 걸릴 수 있다.
    const r = await fetchImpl(new URL("/api/me", url), { signal: AbortSignal.timeout(20_000), redirect: "error" });
    return r.status === 401 && ((await r.json()) as { error?: unknown }).error === "DEVICE_SESSION";
  } catch {
    return false;
  }
}

export interface PublicSetupDeps {
  log: (m: string) => void;
  ask: (q: string) => Promise<string>;
  sleep: (ms: number) => Promise<void>;
  exec: TailscaleExec;
  /** 인터넷 창을 연다. */
  open: (url: string) => Promise<void>;
  settings: { access: boolean; publicPort: number };
  /** 설정 파일에 PUBLIC_ACCESS=on을 쓰고 서비스를 다시 시작한다. 실패하면 까닭. */
  turnOn: () => Promise<string | null>;
  answers: (url: string) => Promise<boolean>;
}

/** 창에서 하는 `pos prepare`의 마지막: 다른 PC에서도 쓸지 묻고, 허용을 돕고, 주소가 답하는지 본다. 남은 일을 돌려준다. */
export async function finishPublic(d: PublicSetupDeps): Promise<string[]> {
  const { log } = d;
  let s = await settle(d, d.exec, 3);
  if (s.state !== "Running" || !s.self) return [];
  log("");
  log("── 다른 PC에서 쓰기");
  if (!d.settings.access) {
    log("   앱 주소를 인터넷에 열면 사무실의 다른 PC에서도 쓸 수 있어요. 책임자가 등록한 PC만 들어와요.");
    if (!isYes(await d.ask("   지금 열까요? (y를 누르고 Enter, 그냥 Enter면 이 PC에서만 써요): "))) {
      log("   이 PC에서만 써요. 나중에 열려면 pos prepare를 다시 하세요.");
      return [];
    }
  }
  if (!s.funnelAllowed) {
    log("   Tailscale 관리 콘솔에서 한 번 허용해야 해요. 허용하는 페이지를 받고 있어요…");
    const url = await funnelConsentUrl(d.exec, d.settings.publicPort);
    if (url) {
      log(`   인터넷 창에서 ${url} 를 열어요. 안 열리면 이 주소를 직접 여세요.`);
      await d.open(url);
      await d.ask("   그 페이지에서 허용(Enable)을 누른 뒤 Enter: ");
    }
    for (let i = 0; i < 10 && !s.funnelAllowed; i++) {
      if (i) await d.sleep(2000);
      s = await readState(d.exec);
    }
    log(s.funnelAllowed ? "   허용됐어요." : "   아직 허용되지 않았어요. 허용하면 앱이 1분 안에 저절로 열어요.");
  }
  if (!d.settings.access) {
    const problem = await d.turnOn();
    if (problem) {
      log(`   ${problem}`);
      return ["다른 PC에서 쓸 앱 주소 열기(pos prepare)"];
    }
  }
  if (!s.funnelAllowed || !s.self) return [LEFT_FUNNEL];
  const url = `https://${s.self.dnsName}/`;
  log(`   ${url} 가 답하는지 보고 있어요. 처음에는 1~2분 걸려요…`);
  for (let i = 0; i < 40; i++) {
    if (i) await d.sleep(3000);
    if (await d.answers(url)) {
      log(`   열려요. 다른 PC에서 여는 주소: ${url}`);
      return [];
    }
  }
  log("   아직 답하지 않아요.");
  return [LEFT_ADDRESS];
}
