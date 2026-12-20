import { PROVISION_NOTE_MAX } from "../../api/provision";
import { Field, inputClass } from "../../components/Field";

/** 이번 제공 비고 칸(창구의 물품 제공·교환). 비워도 된다. 고객 비고와 따로 저장된다. */
export function NoteField({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  return (
    <Field id={id} label="이번 제공 비고" hint="비워도 돼요">
      <input
        id={id}
        name="provisionNote"
        autoComplete="off"
        maxLength={PROVISION_NOTE_MAX}
        placeholder="예: 쌀은 다음 방문 때 드리기로 함"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={`${id}-count`}
        className={inputClass(false)}
      />
      <p id={`${id}-count`} className="text-right text-[12.5px] text-mut">
        <span className="num">{value.length}</span>/{PROVISION_NOTE_MAX}자
      </p>
    </Field>
  );
}
