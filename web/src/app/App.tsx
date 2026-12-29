import { Component, useState, type ErrorInfo, type ReactNode } from "react";
import { createQueryClient } from "./queryClient";
import { DeskHistory } from "./deskHistory";
import type { OpenDesk } from "./desk";
import { DeviceDoor, RegisterPage } from "./DeviceDoor";
import { Gate } from "./Gate";
import { PhoneNotice } from "./PhoneNotice";
import { createRouter } from "./router";
import { CrashScreen } from "./RouteError";

/** 책상 하나에 놓을 것: 그 직원만의 주소 기록과 받아 둔 자료. */
export const openBrowserDesk: OpenDesk = (owner, start, recheckMe) => {
  const history = new DeskHistory(owner, start === "today" ? import.meta.env.BASE_URL : null);
  // 라우터는 만들자마자 주소 기록에 제 칸을 적는다. 그때부터 이 책상의 것이어야 한다.
  history.enter();
  return { router: createRouter(history.window), qc: createQueryClient(recheckMe), history };
};

/** 라우터 바깥(등록, 직원 고르기, 상태 안내)에서 난 오류. 안쪽 화면의 오류는 라우터(RouteError)가 받는다. */
class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error(error, info.componentStack);
  }
  override render() {
    return this.state.failed ? <CrashScreen /> : this.props.children;
  }
}

/** 등록 링크(/register#토큰)로 열었으면 그 화면부터. 직원이 들어오기 전이라 라우터가 아직 없다. */
function Entry({ openDesk }: { openDesk: OpenDesk }) {
  const home = import.meta.env.BASE_URL;
  const [link, setLink] = useState(() => window.location.pathname === `${home}register`);
  if (link)
    return (
      <RegisterPage
        onLeave={() => {
          window.history.replaceState(null, "", home);
          setLink(false);
        }}
      />
    );
  return (
    <DeviceDoor>
      <Gate openDesk={openDesk} />
    </DeviceDoor>
  );
}

export function App({ openDesk = openBrowserDesk }: { openDesk?: OpenDesk }) {
  return (
    <Boundary>
      <PhoneNotice>
        <Entry openDesk={openDesk} />
      </PhoneNotice>
    </Boundary>
  );
}
