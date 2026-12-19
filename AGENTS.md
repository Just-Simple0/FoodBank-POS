# FoodBank POS 작업 규칙

푸드마켓용 로컬 POS 웹앱. 사무실 PC 한 대(Windows)가 서버가 되고, 직원은 Tailscale로 접속해 브라우저로 쓴다. 설계 근거는 `docs/design.md`.

## 공개 저장소
이 저장소는 공개로 전환할 예정이다. 처음부터 공개해도 되는 내용만 넣는다.
- 비밀값(암호, 토큰, 키, `.env` 내용), 실제 이름·주소·전화번호, 고객·직원 데이터, 기관 고유 정보, tailnet 이름·IP, 사무실 정보는 코드·문서·테스트·커밋 메시지 어디에도 넣지 않는다.
- 설정은 환경 변수로 받고, 저장소에는 자리표시 값만 든 `.env.example`만 둔다.
- 테스트·예시 데이터는 가짜만 쓴다. 이메일은 `example.com`, IP는 문서용 대역(`100.64.0.0/10` 안의 임의 값, `192.0.2.0/24`)만.
- 커밋 메시지, PR 본문, PR·이슈 댓글, 릴리스 노트에 AI 도구 작성 표시(`Co-Authored-By` 줄, "Generated with …" 같은 문구)를 넣지 않는다. 커밋 작성자는 저장소 주인 계정으로 한다.

## PR과 리뷰
- 단계마다 PR 하나. 처음에는 draft로 연다.
- Dots가 Ready 전에 먼저 리뷰한다. draft를 열면 바로 보고, 새 커밋이 올라오면 바뀐 코드와 이전 지적이 해결됐는지 다시 본다. 코멘트에 나온 새 문제나 결정도 함께 본다. 처음부터 Ready로 열면 그때 바로 리뷰한다.
- draft에서 내부 리뷰와 Dots 지적을 모두 고치고 CI가 통과한 뒤 Ready로 바꾼다. Ready가 되면 CodeAnt AI가 리뷰한다.
- CodeAnt 리뷰는 한 달 횟수가 정해져 있다. Ready 뒤 고칠 것은 모아서 한 번에 올린다.

## 데이터와 보안
- 실제 고객 데이터를 열거나, 복사하거나, 화면 확인·테스트에 쓰지 않는다. 확인과 테스트는 가짜 데이터만 쓴다.
- 예전 Firebase 프로젝트에 접속하지 않는다.
- PostgreSQL은 127.0.0.1에서만 연다. 앱은 메인 PC의 Tailscale 주소에만 HTTPS로 열고(direct 방식, `tailscale cert`), 127.0.0.1에는 상태 확인만 연다. 0.0.0.0이나 사무실 LAN에 열지 않는다.
- 앱이 스스로 지우는 기능은 만들지 않는다. 지울 때가 된 것은 관리직 알림 → 관리직이 확인하고 실행.
- 알림은 앱 안에서만 보인다. 메일·메신저로 개인정보를 보내지 않는다.
- 백업 내보내기는 관리직만, 관리직이 정한 암호로 암호화한 파일로만 내려준다. 암호는 저장하지 않는다. 앱 화면에는 복원 기능을 두지 않는다.
- 기기 식별: 접속한 tailnet IP를 `tailscale whois`로 조회해 기기를 찾는다. 메인 PC는 여러 직원이 쓰므로 신원 헤더를 믿지 않는 direct 방식이 기본이다(`docs/design.md` 2장).

## Windows 우선
- 메인 PC와 직원 PC는 모두 Windows다. 스크립트는 Node나 PowerShell로 쓰고, bash 전용 스크립트를 만들지 않는다.
- 경로는 `path` 모듈로 다루고, 파일 위치는 환경 변수나 설정으로 받는다.
- 설치는 두 가지다: Scoop(`scoop install`, `scoop update`)과 GitHub Releases의 `.exe` 설치 파일(Inno Setup, `packaging/windows`). 업데이트는 `pos update`(DB 백업 → 새 버전 → 마이그레이션 → 재시작), .exe 설치는 관리직 화면의 업데이트 안내에서도 시작한다. 자동 업데이트는 없다(`docs/design.md` 6장).

## 서버 개발
- `server/`: Node + TypeScript + Express + PostgreSQL(`pg`). 입력 검증은 Zod.
- DB 구조 변경은 `server/migrations/`에 번호를 붙인 새 SQL 파일로만 한다. 이미 올라간 파일은 고치지 않는다.
- 권한 검사는 API에서 한다. 화면에서 숨기는 것은 보조일 뿐이다.
- 테스트: `TEST_DATABASE_URL`(로컬 PostgreSQL 관리자 접속 주소)을 정하고 `npm test`. 테스트마다 임시 DB를 만들고 끝나면 지운다.

## 프론트엔드 스킬
화면을 만들거나 고칠 때 먼저 불러온다.
- 전체 디자인: frontend-design
- 모션·전환: emil-design-eng
- UX·접근성 점검: web-design-guidelines. 화면 하나를 끝낼 때마다 이 기준으로 점검한다. 한국어 화면에는 영어 대소문자·따옴표 규칙을 그대로 적용하지 않는다.
- 시각 확인: 브라우저나 Playwright로 실제 화면을 열어 확인(가짜 데이터).

## 스택
Vite + React + TypeScript, React Router, TanStack Query, TanStack Table(50행, ▲▼ 정렬), Tailwind + shadcn/ui, react-day-picker, React Hook Form + Zod, 엑셀은 fflate(압축)와 브라우저 DOMParser로 직접 읽고 쓴다(web/src/lib/xlsx.ts). SheetJS는 npm 판이 오래됐고 ExcelJS는 알려진 취약점이 있는 의존성을 끌고 와서 쓰지 않는다.

## 차트·숫자·전환 (지금 POS 화면 기준으로 고른 것만)
- 차트: Recharts(shadcn/ui Charts). 지금 차트는 대시보드의 방문 추이 선 그래프 하나뿐이다. 이걸 옮기고, 새 차트는 요청이 있을 때만 추가한다.
- 필터 바꿀 때 깜빡임 없애기: TanStack Query `placeholderData: keepPreviousData`. 스켈레톤은 처음 열 때만 보이고, 기간·검색을 바꿀 때는 이전 내용을 둔 채 작은 진행 표시만 띄운다. 대상: 통계의 제공·방문·생명사랑 표(기간 선택), 고객·제공 목록 검색과 페이지 이동, 대시보드.
- KPI 숫자: NumberFlow. 대상: 대시보드의 이용 고객 수·오늘 제공 물품 수와 "이전 대비", 통계 상단의 일일 방문자·일일 물품·월 방문자와 방문률.
- 탭 전환: Motion `layoutId`로 선택 표시만 옮긴다. 200ms 안쪽, `prefers-reduced-motion`이면 즉시 바뀐다. 대상: 통계의 제공·방문·생명사랑 탭.
