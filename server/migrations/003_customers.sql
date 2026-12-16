-- 4단계: 고객 관리.
-- 이름(공백·하이픈·대소문자 무시)+생년월일로 같은 고객을 찾는다(추가할 때 확인, 엑셀 올리기 맞춰 보기).
-- 지우는 글자 목록은 src/customer-data.ts의 nameNormSql과 같아야 색인을 쓴다.
CREATE INDEX customers_name_norm_birth ON customers ((regexp_replace(lower(name), '[ \t\n\v\f\r\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff-]', '', 'g')), birth);
-- 승인 요청을 낸 사람별로 보기(내 요청).
CREATE INDEX approvals_requested_by_time ON approvals(requested_by, requested_at DESC);
