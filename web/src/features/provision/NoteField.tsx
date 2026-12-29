import { normalizeNote, PROVISION_NOTE_MAX } from "../../api/provision";
import { Field, inputClass } from "../../components/Field";
import { hasRrn } from "../../lib/rrn";

/**
 * 이번 제공 비고 칸(창구의 물품 제공·교환). 비워도 된다. 고객 비고와 따로 저장된다.
 * 주민번호 모양은 서버가 받지 않으니 칸 아래에 바로 알린다. 다른 PC에도 보내지 않는다(ProvideTab의 SharedNote).
 */
export function NoteField({ id, value, onChange, help }: { id: string; value: string; onChange: (v: string) => void; help?: string }) {
  const error = hasRrn(normalizeNote(value)) ? "주민등록번호는 적지 않아요." : undefined;
  return (
    <div className="relative">
      <Field id={id} label="이번 제공 비고" hint="비워도 돼요" error={error}>
        <input
          id={id}
          name="provisionNote"
          autoComplete="off"
          maxLength={PROVISION_NOTE_MAX}
          placeholder="예: 쌀은 다음 방문 때 드리기로 함"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={[error && `${id}-error`, `${id}-count`, help && `${id}-help`].filter(Boolean).join(" ")}
          className={inputClass(!!error)}
        />
      </Field>
      {/* 글자 수는 이름표 줄 오른쪽 끝에(아래로 한 줄을 더 쓰지 않게). */}
      <p id={`${id}-count`} className="absolute top-0 right-0 text-[12.5px] leading-[20px] text-mut">
        <span className="num">{value.length}</span>/{PROVISION_NOTE_MAX}자
      </p>
      {help && (
        <p id={`${id}-help`} className="mt-1.5 text-[12.5px] text-mut">
          {help}
        </p>
      )}
    </div>
  );
}
