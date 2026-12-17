-- 9단계: 매일 밤 자동 백업과 업데이트 전 백업의 기록(설계 5·6장).
-- 파일 내용이나 경로는 남기지 않고 파일 이름·크기·결과만 남긴다. 앱은 이 표도 스스로 지우지 않는다.
CREATE TABLE backup_runs (
  id          bigserial PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN ('nightly', 'update', 'manual')),
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  ok          boolean,
  size        bigint CHECK (size IS NULL OR size >= 0),
  file        text,
  reason      text CHECK (reason IS NULL OR reason IN ('folder_missing', 'dump_unavailable', 'dump_failed', 'write_failed', 'verify_failed', 'timed_out'))
);
CREATE INDEX backup_runs_kind_started ON backup_runs(kind, started_at DESC);
