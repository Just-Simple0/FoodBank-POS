-- 매일 자동 백업의 시각(#106). 책임자가 화면에서 정하면 한 줄이 생기고, 그때부터 pos.env의 BACKUP_AT보다 먼저다.
-- 줄이 없으면 BACKUP_AT(없으면 02:00)을 쓴다. 누가 바꿨는지는 감사 기록에 남는다.
CREATE TABLE backup_time (
  id          boolean PRIMARY KEY DEFAULT true CHECK (id),                     -- 늘 한 줄
  at_minute   integer NOT NULL CHECK (at_minute BETWEEN 0 AND 1439),           -- 한국 시간 하루 중 분
  changed_at  timestamptz NOT NULL
);
