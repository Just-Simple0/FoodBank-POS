import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, NETWORK_ERROR } from "../api/client";
import { prepareRegister, registerPc, renewSession, setBlock, useBlock, useNewWeb, type RegisterResult } from "../api/deviceSession";
import { meQuery, pinStaffQuery, type ThisPc } from "../api/me";
import { Button } from "../components/Button";
import { CopyButton } from "../components/CopyButton";
import { DoneMark } from "../components/DoneMark";
import { Icon } from "../components/Icon";
import { Tag } from "../components/Tag";
import { dismissAllToasts } from "../components/toast";
import { clearDrafts } from "../features/provision/draft";
import { josa } from "../lib/josa";
import { shake } from "../lib/motion";
import { useDocumentTitle } from "../lib/useDocumentTitle";
import { renewOnce } from "./autoRenew";
import { hideAddress } from "./deskHistory";
import { DigitBoxes } from "./DigitBoxes";
import { isOldScreen } from "./oldScreen";
import { inApp, inIpadTab, inKakao } from "./openedIn";
import { DoorActions, DoorFrame, DoorWait, StateLayout, whoOf } from "./StateScreen";

/**
 * 쓸 수 있는 PC만 안쪽(Gate)으로 보내는 문. 등록 안 됐거나 멈춘 PC에는 PC 이름도 직원도 보이지 않는다.
 * 메인 PC는 서버가 기기 세션을 묻지 않아 늘 그냥 지난다.
 */
export function DeviceDoor({ children }: { children: ReactNode }) {
  const block = useBlock();
  if (block === "suspended") return <Suspended />;
  if (block === "unregistered") return <Unregistered />;
  return children;
}

/** 앞사람이 보던 것을 이 브라우저에서 지운다: 받아 둔 목록, 창구의 임시 저장, 떠 있는 알림, 주소. 치워 둔 화면(app/desk.ts)은 Gate가 사라지며 모두 버린다. */
function useForgetScreens() {
  const qc = useQueryClient();
  useLayoutEffect(() => {
    qc.clear();
    dismissAllToasts();
    return hideAddress();
  }, [qc]);
  // 사라지는 화면이 마지막으로 적은 임시 저장까지 지워지게, 그 정리가 끝난 뒤에.
  useEffect(() => {
    clearDrafts();
  }, []);
}

/** 모든 PC를 새로 고치기로 한 업데이트 뒤의 옛 화면이면 스스로 새로 고친다. 적던 번호나 읽을 안내가 있으면(idle이 아니면) 기다린다. */
function useDoorRenew(idle: boolean) {
  const web = useNewWeb();
  useEffect(() => {
    if (web && idle && isOldScreen([...web])) renewOnce(web);
  }, [web, idle]);
}

const CHECK_MS = 30_000;
/** 번호 화면을 띄워 둔 채 업데이트해도 알게 다시 묻는 간격. 미리 받아 둔 문제도 새것으로 바뀐다. */
const PREPARE_MS = 60_000;

/** 책임자가 중지한 PC. 재연결하면 등록은 그대로라 저절로 이어진다. */
function Suspended() {
  useForgetScreens();
  useDoorRenew(true);
  useEffect(() => {
    const check = () => void renewSession().catch(() => undefined);
    const timer = setInterval(check, CHECK_MS);
    window.addEventListener("focus", check);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, []);
  return (
    <StateLayout
      tag={<Tag tone="red">사용 중지</Tag>}
      title="책임자가 사용을 멈춘 PC예요"
      text={["다시 쓰려면 책임자에게 재연결해 달라고 하세요. \n재연결되면 이 화면이 저절로 바뀌어요."]}
    />
  );
}

function Unregistered() {
  useForgetScreens();
  const [result, setResult] = useState<RegisterResult | null>(null);
  const enter = () => setBlock(null);
  if (result) return result.already ? <Already pc={result.pc} onEnter={enter} /> : <Done pc={result.pc} onEnter={enter} />;
  if (inApp()) return <InApp />;
  if (inIpadTab()) return <IpadTab />;
  return <CodeScreen onResult={setResult} />;
}

const LENGTH = 8;

/** 등록 안 된 PC: 번호 칸만 있다. 번호가 왜 안 되는지(틀림·만료·이미 씀·취소)는 서버도 가르쳐 주지 않는다. */
function CodeScreen({ onResult }: { onResult: (r: RegisterResult) => void }) {
  const id = useId();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const ref = useRef<HTMLInputElement>(null);

  // 등록에 쓸 문제를 미리 받는다. 받지 못해도 번호를 넣을 때 다시 받는다.
  const prepare = () => void prepareRegister().catch(() => undefined);
  useEffect(() => {
    prepare();
    ref.current?.focus();
    const timer = setInterval(prepare, PREPARE_MS);
    return () => clearInterval(timer);
  }, []);
  useDoorRenew(code === "" && !pending && !error);

  const wrong = (message: string) => {
    setError(message);
    shake(ref.current?.parentElement);
    ref.current?.focus();
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    if (code.length < LENGTH) return wrong("등록 번호는 숫자 8자리예요.");
    setPending(true);
    try {
      onResult(await registerPc({ code }));
    } catch (err) {
      setPending(false);
      const api = err instanceof ApiError ? err : null;
      wrong(api?.code === "INVITE_INVALID" ? "쓸 수 없는 번호예요. 책임자에게 번호를 확인하세요." : (api?.message ?? "등록하지 못했어요. 잠시 뒤 다시 해 보세요."));
      prepare();
    }
  }

  return (
    <StateLayout tag={<Tag tone="yellow">등록 안 된 PC</Tag>} title="이 PC를 먼저 등록해 주세요" text={["책임자에게 등록 링크나 번호를 받으세요."]}>
      <form onSubmit={(e) => void submit(e)} noValidate>
        <div className="mt-[30px] flex flex-col gap-2.5">
          <label htmlFor={id} className="text-[14px] font-bold text-ink2">
            등록 번호
          </label>
          <DigitBoxes
            ref={ref}
            id={id}
            length={LENGTH}
            gapAt={4}
            value={code}
            onChange={(v) => {
              setCode(v);
              setError(null);
            }}
            invalid={!!error}
            aria-describedby={`${id}-error`}
          />
          {/* 오류가 떠도 아래 단추가 밀리지 않게 한 줄 자리를 늘 둔다. */}
          <div className="mt-0.5 min-h-6 text-[15.5px] font-semibold">
            <p id={`${id}-error`} role="alert" className="flex items-center gap-[7px] text-red empty:hidden">
              {error && (
                <>
                  <Icon name="alert" size={16} />
                  {error}
                </>
              )}
            </p>
          </div>
        </div>
        <DoorActions>
          <Button type="submit" variant="primary" size="lg" keys={["Enter"]} pending={pending}>
            등록하기
          </Button>
        </DoorActions>
      </form>
    </StateLayout>
  );
}

/** 「등록했어요」를 읽을 틈. 그사이 직원 목록을 받아 둔다. */
const DONE_MS = 2200;

function Done({ pc, onEnter }: { pc: ThisPc | null; onEnter: () => void }) {
  const qc = useQueryClient();
  useDocumentTitle("PC 등록");
  const enter = useRef(onEnter);
  useEffect(() => {
    void qc.prefetchQuery(meQuery);
    void qc.prefetchQuery(pinStaffQuery);
    const timer = setTimeout(() => enter.current(), DONE_MS);
    return () => clearTimeout(timer);
  }, [qc]);
  return (
    <DoorFrame who={pc ? whoOf(pc) : undefined}>
      <DoneMark />
      <div role="status">
        <h1 className="mt-6 text-[38px] leading-[1.32] font-extrabold tracking-[-0.03em] text-balance text-forest max-[1099px]:text-[30px]">
          {pc ? `${josa(pc.name, "(으)로")} 등록했어요` : "등록했어요"}
        </h1>
      </div>
    </DoorFrame>
  );
}

function Already({ pc, onEnter }: { pc: ThisPc | null; onEnter: () => void }) {
  return (
    <StateLayout
      tag={<Tag tone="green">등록된 PC</Tag>}
      title="이미 등록된 PC예요"
      who={pc ? whoOf(pc) : undefined}
      text={["이미 등록돼 있어서 이번에는 링크를 쓰지 않았어요."]}
    >
      <DoorActions>
        <Button autoFocus variant="primary" size="lg" keys={["Enter"]} onClick={onEnter}>
          들어가기
        </Button>
      </DoorActions>
    </StateLayout>
  );
}

/** 카카오톡 같은 앱 안. 등록이 남지 않아 링크를 쓰지 않는다. token이 있으면 링크째 복사한다. */
function InApp({ token }: { token?: string }) {
  const url = window.location.origin + (token ? `/register#${token}` : "/");
  return (
    <StateLayout
      tag={<Tag tone="yellow">{inKakao() ? "카카오톡 안에서 열림" : "다른 앱 안에서 열림"}</Tag>}
      title="크롬이나 엣지에서 열어 주세요"
      text={[token ? "링크를 복사해 크롬이나 엣지 주소창에 붙여 넣으면 등록돼요." : "주소를 복사해 크롬이나 엣지 주소창에 붙여 넣으세요."]}
    >
      <DoorActions>
        <CopyButton autoFocus text={url} label={token ? "링크 복사" : "주소 복사"} size="lg" className="min-w-[140px]" />
      </DoorActions>
    </StateLayout>
  );
}

function IpadTab() {
  return (
    <StateLayout
      tag={<Tag tone="yellow">아이패드</Tag>}
      title="홈 화면에 먼저 추가해 주세요"
      text={["사파리의 공유 단추에서 ‘홈 화면에 추가’를 누르고,\n홈 화면에 생긴 앱을 열어 등록 번호를 넣으세요."]}
    />
  );
}

type LinkState = { k: "busy" } | { k: "result"; result: RegisterResult } | { k: "bad" } | { k: "failed"; message: string; network: boolean };

/**
 * 등록 링크(/register#토큰)를 열었을 때. 누를 것 없이 바로 등록한다.
 * 토큰은 읽자마자 주소에서 지운다. 앱 안 브라우저에서만 남겨 둔다: 「다른 브라우저로 열기」가 이 주소를 그대로 넘기고, 거기서는 링크를 쓰지 않는다.
 */
export function RegisterPage({ onLeave }: { onLeave: () => void }) {
  const [link, setLink] = useState(() => ({ token: window.location.hash.slice(1) }));
  const [state, setState] = useState<LinkState>({ k: "busy" });
  const handled = useRef<unknown>(null);
  const elsewhere = inApp() ? "app" : inIpadTab() ? "ipad" : null;
  const leave = useRef(onLeave);

  async function register() {
    setState({ k: "busy" });
    try {
      setState({ k: "result", result: await registerPc({ token: link.token }) });
    } catch (err) {
      const api = err instanceof ApiError ? err : null;
      if (api?.code === "INVITE_INVALID") setState({ k: "bad" });
      // 메인 PC 안의 주소에는 등록이 없다. 그냥 쓰면 된다.
      else if (api?.status === 404) leave.current();
      else setState({ k: "failed", message: api?.message ?? "이 PC를 등록하지 못했어요.", network: api?.code === NETWORK_ERROR });
    }
  }

  // 같은 탭의 주소창에 다른 링크를 붙여 넣으면 화면이 새로 열리지 않고 # 뒤만 바뀐다.
  useEffect(() => {
    const onHash = () => window.location.hash.length > 1 && setLink({ token: window.location.hash.slice(1) });
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => {
    if (!link.token) return leave.current();
    if (elsewhere === "app" || handled.current === link) return;
    handled.current = link;
    // 홈 화면에 추가하면 지금 주소가 앱의 첫 주소가 되므로 아이패드에서는 앱 주소로 바꾼다.
    window.history.replaceState(null, "", elsewhere === "ipad" ? import.meta.env.BASE_URL : window.location.pathname);
    if (!elsewhere) void register();
    // 새 링크가 왔을 때만.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link, elsewhere]);

  const enter = () => {
    setBlock(null);
    leave.current();
  };

  if (!link.token) return null;
  if (elsewhere === "app") return <InApp token={link.token} />;
  if (elsewhere === "ipad") return <IpadTab />;
  if (state.k === "result") return state.result.already ? <Already pc={state.result.pc} onEnter={enter} /> : <Done pc={state.result.pc} onEnter={enter} />;
  if (state.k === "bad")
    return (
      <StateLayout tag={<Tag tone="red">못 쓰는 링크</Tag>} title="쓸 수 없는 등록 링크예요" text={["책임자에게 새 링크나 번호를 받으세요."]}>
        <DoorActions>
          <Button
            autoFocus
            variant="primary"
            size="lg"
            keys={["Enter"]}
            onClick={() => {
              setBlock("unregistered");
              leave.current();
            }}
          >
            번호 넣기
          </Button>
        </DoorActions>
      </StateLayout>
    );
  if (state.k === "failed")
    return (
      <StateLayout tag={<Tag tone="red">등록 안 됨</Tag>} title={state.network ? "서버에 연결하지 못했어요" : "이 PC를 등록하지 못했어요"} text={[state.message]}>
        <DoorActions>
          <Button autoFocus variant="primary" size="lg" keys={["Enter"]} onClick={() => void register()}>
            다시 시도
          </Button>
        </DoorActions>
      </StateLayout>
    );
  return (
    <DoorFrame>
      <DoorWait>등록하고 있어요…</DoorWait>
    </DoorFrame>
  );
}
