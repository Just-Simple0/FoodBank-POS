import { useRef } from "react";
import { Button } from "../../components/Button";
import { Modal } from "../../components/Modal";
import type { ChangeNote } from "./useChanges";

function Items({ items }: { items: readonly string[] }) {
  return (
    <ul className="mt-1.5 flex list-disc flex-col gap-1.5 pl-5 marker:text-under">
      {items.map((text, i) => (
        <li key={i} className="break-words">
          {text}
        </li>
      ))}
    </ul>
  );
}

const groupClass = "mt-3 text-[13px] font-bold text-mut";

/** 버전마다 바뀐 점. 글은 GitHub에서 받은 것일 수 있어 글자로만 그린다(HTML이나 링크를 만들지 않는다). */
export function ChangesDialog({ open, onClose, title, versions, restoreFocus }: { open: boolean; onClose: () => void; title: string; versions: readonly ChangeNote[]; restoreFocus?: () => void }) {
  const body = useRef<HTMLDivElement>(null);
  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={title}
      closeButton
      className="w-[min(92vw,38rem)]"
      // 막 들어와 찍은 바코드의 Enter가 읽기도 전에 창을 닫지 않게, 초점은 단추가 아니라 글에 둔다.
      initialFocus={() => body.current}
      restoreFocus={restoreFocus}
      footer={
        <Button variant="primary" keys={["Esc"]} onClick={onClose}>
          닫기
        </Button>
      }
    >
      <div ref={body} tabIndex={-1} className="flex flex-col gap-5 text-[15px] text-ink outline-none">
        {versions.map((v) => (
          <section key={v.version} aria-label={v.version}>
            <h3 className="num text-[16px] font-extrabold text-forest">{v.version}</h3>
            {v.managers?.length ? (
              <>
                {v.everyone.length > 0 && (
                  <>
                    <h4 className={groupClass}>모두에게</h4>
                    <Items items={v.everyone} />
                  </>
                )}
                <h4 className={groupClass}>책임자에게만</h4>
                <Items items={v.managers} />
              </>
            ) : (
              <Items items={v.everyone} />
            )}
          </section>
        ))}
      </div>
    </Modal>
  );
}
