import { useState } from "react";
import { downloadManual, manualUrl } from "../../api/manuals";
import { ROLE_LABEL, type Role } from "../../api/me";
import { myTurn } from "../../api/turn";
import { useActiveMe } from "../../app/activeMe";
import { Button } from "../../components/Button";
import { toastError, toastSuccess } from "../../components/toast";
import { saveBlob } from "../../lib/saveBlob";
import { Card } from "./Card";

/** 앱에 함께 든 설명서(#100). 담당자는 담당자용만, 책임자는 둘 다. */
export function ManualCard() {
  const manager = useActiveMe().user.role === "manager";
  return (
    <Card title="설명서" description="지금 쓰는 버전에 맞는 설명서예요. 내려받아 인쇄할 수도 있어요.">
      <ul className="flex flex-col gap-2">
        {(manager ? (["manager", "staff"] as const) : (["staff"] as const)).map((book) => (
          <Row key={book} book={book} />
        ))}
      </ul>
    </Card>
  );
}

function Row({ book }: { book: Role }) {
  const [busy, setBusy] = useState<"open" | "save" | null>(null);
  const name = `${ROLE_LABEL[book]}용`;

  /** 기다리는 사이 잠겼으면 알림은 이 직원이 돌아온 뒤에 보인다. */
  async function run(what: "open" | "save", job: () => Promise<string | null>, giveUp?: () => void) {
    if (busy) return;
    setBusy(what);
    const back = myTurn();
    try {
      const done = await job();
      await back();
      if (done) toastSuccess(done);
    } catch (err) {
      giveUp?.();
      await back();
      toastError(err, "설명서를 받지 못했어요. 잠시 뒤 다시 해 보세요.");
    } finally {
      setBusy(null);
    }
  }

  function open() {
    if (busy) return;
    // 누른 그 순간에 탭을 열어야 브라우저가 막지 않는다. 주소는 물어본 뒤에 보낸다.
    const tab = window.open("", "_blank");
    if (!tab) return toastError(null, "브라우저가 새 탭을 막았어요. 이 주소의 팝업을 허용하거나 내려받기를 눌러 주세요.");
    tab.document.title = `${name} 설명서`;
    tab.document.body.textContent = "설명서를 여는 중이에요.";
    void run(
      "open",
      async () => {
        const url = await manualUrl(book);
        if (!tab.closed) {
          tab.opener = null;
          tab.location.replace(url);
        }
        return null;
      },
      () => tab.close(),
    );
  }

  const save = () =>
    void run("save", async () => {
      const { blob, filename } = await downloadManual(book);
      saveBlob(blob, filename);
      return `${name} 설명서를 내려받았어요.`;
    });

  return (
    <li className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-[15px] font-semibold">{name}</span>
      <span className="flex gap-2">
        <Button size="sm" pending={busy === "open"} disabled={busy === "save"} onClick={open} aria-label={`${name} 설명서 새 탭에서 열기`}>
          열기
        </Button>
        <Button size="sm" icon="dl" pending={busy === "save"} disabled={busy === "open"} onClick={save} aria-label={`${name} 설명서 내려받기`}>
          내려받기
        </Button>
      </span>
    </li>
  );
}
