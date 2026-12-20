-- 기능 추가 #33: 제공 한 건마다 남기는 비고(고객 비고 customers.note와 따로). 비워 둘 수 있다.
-- 예전 기록과 이 열이 없던 때의 백업을 되살린 DB는 빈 글자로 채워진다.
ALTER TABLE provisions ADD COLUMN note text NOT NULL DEFAULT '';
ALTER TABLE provisions ADD CONSTRAINT provisions_note_length CHECK (char_length(note) <= 200);
