-- 창구에서 분류 색을 쓸 자리(#112). 담은 차례대로 자리를 주고, 빠진 분류의 자리('')는 다음 새 분류가 쓴다.
-- 물품을 빼도 남은 분류의 색이 그대로이고 어느 PC에서나 같게, 담은 줄과 함께 적어 둔다.
ALTER TABLE counter_visitors ADD COLUMN category_slots text[] NOT NULL DEFAULT '{}';
