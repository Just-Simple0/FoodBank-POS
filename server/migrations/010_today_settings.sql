-- 기능 추가 #49: 오늘 화면의 카드 자리와 더 볼 카드(직원 계정마다). 줄이 없으면 처음 배치이고 더 볼 카드는 모두 꺼져 있다.
CREATE TABLE today_settings (
  user_id     bigint PRIMARY KEY REFERENCES users(id),
  card_order  text[] NOT NULL DEFAULT '{}',   -- 늘 보이는 여섯 카드의 자리. 비어 있으면 처음 배치
  extras      text[] NOT NULL DEFAULT '{}',   -- 켠 더 볼 카드, 보이는 순서대로
  updated_at  timestamptz NOT NULL DEFAULT now()
);
