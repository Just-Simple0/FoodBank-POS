# FoodBank POS

푸드마켓(푸드뱅크)에서 물품 제공·고객·통계를 관리하는 로컬 POS 웹앱입니다.

- 사무실 PC 한 대(Windows)가 서버입니다. 데이터는 그 PC의 PostgreSQL에만 저장됩니다.
- 직원은 PC에서 이름을 고르고 PIN을 넣어 씁니다. 직원은 책임자가 이름과 임시 PIN으로 만듭니다.
- 다른 PC는 책임자가 만든 등록 링크를 한 번 열거나 등록 번호를 넣어 등록합니다. 등록 안 된 PC에서는 아무것도 보이지 않습니다.

설계는 [`docs/design.md`](docs/design.md), 작업 규칙은 [`AGENTS.md`](AGENTS.md)에 있습니다.

## 진행 상황

- 1단계: DB 스키마, API 서버, Tailscale 신원·기기 확인
- 2단계: 화면 틀(왼쪽 메뉴, 역할별 메뉴), 승인 대기·차단 안내, 내 정보, 공통 표·모달·토스트
- 3단계: 물품 제공·교환(30점 한도, 한 달 한 번, 분류 정책, 생명사랑, 바코드·이름으로 담기, 대기 고객별 장바구니)
- 4단계: 고객 관리(목록·찾기, 추가·고치기·지우기, 엑셀 올리기·내보내기, 담당자는 승인 요청)
- 5단계: 상품 관리(목록·찾기, 고치기·지우기, 엑셀 올리기·내보내기, 겹친 바코드 정리)와 분류 정책 화면
- 6단계: 통계(오늘·이번 달 카드, 물품 제공 내역, 이용자별 방문 일자, 생명사랑 현황)와 엑셀 내려받기
- 7단계: 관리 화면(승인 요청, 직원, PC, 감사 기록, 알림, 오래된 기록·고객 정리, 백업 내보내기)
- 8단계: 오늘 화면, 내 정보
- 9단계: 메인 PC 설치·운영(`pos setup`, `pos service`, 매일 밤 백업, `pos update`). 설치 방법은 [`docs/install.md`](docs/install.md)
- 10단계: 예전 앱 데이터 옮기기 도구(`pos import-legacy`, `pos verify-legacy`, 연습용 `pos legacy-fake`). 순서는 [`docs/migration.md`](docs/migration.md)
- 11단계: `.exe` 설치 파일(GitHub Releases)과 책임자 화면의 업데이트 안내
- 접속 방식 바꾸기: Tailscale 신원 대신 PC 등록과 PIN(서버와 화면, 설치 마법사까지)

개발자가 시험 PC에 깔아 합성 데이터로 화면을 보는 순서는 [`docs/try-on-windows.md`](docs/try-on-windows.md)에 있습니다.

## 개발

Node.js 22.22 이상과 PostgreSQL 16이 필요합니다.

```powershell
npm install
copy .env.example .env      # 값 채우기
npm run build                # 화면(web/dist)과 서버를 빌드
npm run pos -- migrate
npm run pos -- create-manager --name 이름   # PIN은 물어봅니다
npm run pos -- start         # http://127.0.0.1:3000/
```

### 가짜 데이터로 화면 보기

실제 데이터 없이 화면을 확인할 때는 데모 서버를 씁니다. 로컬 PostgreSQL에 임시 DB를 만들어 가짜 계정·기기·고객·상품을 넣고, 끝내면 지웁니다. 개발 PC에서만 켜세요(`DATABASE_URL`이 정해져 있으면 켜지지 않아요).

```powershell
npm run build -w web
$env:TEST_DATABASE_URL = "postgres://postgres:암호@127.0.0.1:5432/postgres"
npm run demo -w server       # http://127.0.0.1:3100/__demo 에서 누구로 들어갈지 고르기(다른 PC는 http://localhost:3101)
```

화면을 고치면서 바로 보려면 데모 서버를 켜 둔 채 `npm run dev:web`을 씁니다. http://127.0.0.1:5173/__demo 에서 누구로 들어갈지 고르면 `/api`는 데모 서버로 넘어갑니다. 다른 곳으로 넘기려면 `POS_DEV_API`를 정합니다.

테스트는 로컬 PostgreSQL에 임시 DB를 만들어 돌립니다.

```powershell
$env:TEST_DATABASE_URL = "postgres://postgres:암호@127.0.0.1:5432/postgres"
npm test
```

## `pos` 명령

| 명령 | 하는 일 |
|---|---|
| `pos setup` | 메인 PC 처음 설치: 데이터 폴더·DB·설정 파일·첫 책임자 계정(`--test-install`: 개발자가 확인해 보는 시험 설치로 표시) |
| `pos prepare` | 메인 PC 준비를 이어서: 절전, Tailscale, 다른 PC에서 쓸 앱 주소(설치 마법사가 하는 일) |
| `pos public-access on\|off` | 다른 PC에서 쓰는 앱 주소를 열거나 닫기 |
| `pos service install\|status\|uninstall` | PostgreSQL과 앱을 Windows 서비스로 등록·상태 보기·등록 지우기 |
| `pos update [--check]` | 새 버전 확인 → 설치 파일 받기 → 앱 멈춤 → 백업 → 새 버전 설치 파일 실행 → DB 구조 변경 → 다시 시작 |
| `pos backup` | 지금 바로 백업(매일 밤 백업과 같은 폴더·암호) |
| `pos start` | API 서버 시작(DB 변경이 남아 있으면 시작하지 않음), 매일 밤 백업 예약 |
| `pos migrate` | DB 구조 변경 적용 |
| `pos create-manager --name <이름>` | 책임자 만들기(PIN은 물어봄) |
| `pos reset-pin [--id <번호>]` | 책임자에게 임시 PIN을 만들어 한 번 보여 주기(잊었거나 잠겼을 때) |
| `pos after-restore` | 백업을 되살린 뒤 앱을 켜기 전에: DB 구조를 맞추고 메인 PC 말고 모든 PC를 중지 |
| `pos decrypt-backup <백업 파일>` | 백업을 암호로 풀어 `pg_restore`용 파일로 |
| `pos import-legacy <내보낸 폴더>` | 예전 앱에서 내보낸 데이터를 빈 DB에 옮기기([`docs/migration.md`](docs/migration.md)) |
| `pos verify-legacy <내보낸 폴더>` | 옮긴 데이터를 내보낸 파일과 맞춰 보기 |
| `pos legacy-fake <폴더> [--demo]` | 연습용 가짜 내보내기 폴더 만들기(`--demo`: 화면을 두루 볼 시험용 합성 데이터, [`docs/try-on-windows.md`](docs/try-on-windows.md)) |

메인 PC 설치·백업 되살리기·업데이트는 [`docs/install.md`](docs/install.md)에 있습니다. GitHub Releases의 `.exe` 설치 파일로 깝니다.

## 데이터 원칙

- 앱은 스스로 데이터를 지우지 않습니다. 지울 때가 된 것은 책임자에게 알리고, 책임자가 확인하고 실행합니다.
- 저장소에는 실제 데이터·비밀값을 넣지 않습니다. 테스트는 가짜 데이터만 씁니다.
