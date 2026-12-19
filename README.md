# FoodBank POS

푸드마켓(푸드뱅크)에서 물품 제공·고객·통계를 관리하는 로컬 POS 웹앱입니다.

- 사무실 PC 한 대(Windows)가 서버입니다. 데이터는 그 PC의 PostgreSQL에만 저장됩니다.
- 직원은 [Tailscale](https://tailscale.com)로 서버에 접속해 브라우저로 씁니다. 별도 비밀번호 없이 Tailscale 계정으로 확인합니다.
- 계정은 첫 접속 때 관리직이 승인하고, 승인된 계정은 기기를 3대까지 자동 등록합니다.

설계는 [`docs/design.md`](docs/design.md), 작업 규칙은 [`AGENTS.md`](AGENTS.md)에 있습니다.

## 진행 상황

- 1단계: DB 스키마, API 서버, Tailscale 신원·기기 확인
- 2단계: 화면 틀(왼쪽 메뉴, 역할별 메뉴), 승인 대기·차단 안내, 내 정보, 공통 표·모달·토스트
- 3단계: 물품 제공·교환(30점 한도, 한 달 한 번, 분류 정책, 생명사랑, 바코드·이름으로 담기, 대기 고객별 장바구니)
- 4단계: 고객 관리(목록·찾기, 추가·고치기·지우기, 엑셀 올리기·내보내기, 사무직은 승인 요청)
- 5단계: 상품 관리(목록·찾기, 고치기·지우기, 엑셀 올리기·내보내기, 겹친 바코드 정리)와 분류 정책 화면
- 6단계: 통계(오늘·이번 달 카드, 물품 제공 내역, 이용자별 방문 일자, 생명사랑 현황)와 엑셀 내려받기
- 7단계: 관리 화면(승인 요청, 사용자·기기, 감사 기록, 알림, 오래된 기록·고객 정리, 백업 내보내기)
- 8단계: 대시보드, 내 정보
- 9단계: 메인 PC 설치·운영(Scoop, `pos setup`, `pos service`, 매일 밤 백업, `pos update`). 설치 방법은 [`docs/install.md`](docs/install.md)
- 10단계: 예전 앱 데이터 옮기기 도구(`pos import-legacy`, `pos verify-legacy`, 연습용 `pos legacy-fake`). 순서는 [`docs/migration.md`](docs/migration.md)
- 11단계: `.exe` 설치 파일(GitHub Releases)과 관리직 화면의 업데이트 안내

개발자가 시험 PC에 깔아 합성 데이터로 화면을 보는 순서는 [`docs/try-on-windows.md`](docs/try-on-windows.md)에 있습니다.

## 개발

Node.js 22.22 이상과 PostgreSQL 16이 필요합니다.

```powershell
npm install
copy .env.example .env      # 값 채우기
npm run build                # 화면(web/dist)과 서버를 빌드
npm run pos -- migrate
npm run pos -- create-manager --login 관리직계정@example.com --name 이름
npm run pos -- start         # API와 화면을 같은 주소에서
```

### 가짜 데이터로 화면 보기

실제 데이터 없이 화면을 확인할 때는 데모 서버를 씁니다. 로컬 PostgreSQL에 임시 DB를 만들어 가짜 계정·기기·고객·상품을 넣고, 끝내면 지웁니다. 개발 PC에서만 켜세요(`DATABASE_URL`이 정해져 있으면 켜지지 않아요).

```powershell
npm run build -w web
$env:TEST_DATABASE_URL = "postgres://postgres:암호@127.0.0.1:5432/postgres"
npm run demo -w server       # http://127.0.0.1:3100/__demo 에서 누구로 접속할지 고르기
```

화면을 고치면서 바로 보려면 데모 서버를 켜 둔 채 `npm run dev:web`을 씁니다. http://127.0.0.1:5173/__demo 에서 누구로 접속할지 고르면 `/api`는 데모 서버로 넘어갑니다. 실제 API(`pos start`)는 Tailscale로 접속한 기기의 요청만 받으므로 개발 서버에서 바로 붙일 수 없어요.

테스트는 로컬 PostgreSQL에 임시 DB를 만들어 돌립니다.

```powershell
$env:TEST_DATABASE_URL = "postgres://postgres:암호@127.0.0.1:5432/postgres"
npm test
```

## Tailscale Serve 시험

새 설치는 direct 방식(앱이 메인 PC의 Tailscale 주소에 HTTPS를 직접 엶)이라 이 시험이 필요 없습니다. 관리직만 쓰는 메인 PC에서 serve 방식(`IDENTITY_MODE=serve`)을 쓰려 할 때, Serve가 접속한 기기의 주소를 앱에 넘겨주는지 확인합니다(`docs/design.md` 2장).

```powershell
node tools/serve-check.mjs          # 창 1
tailscale serve 3999                # 창 2, 나온 https 주소를 다른 기기 브라우저에서 열기
```

## `pos` 명령

| 명령 | 하는 일 |
|---|---|
| `pos setup` | 메인 PC 처음 설치: 데이터 폴더·DB·설정 파일·첫 관리직 계정(`--test-install`: 개발자가 확인해 보는 시험 설치로 표시) |
| `pos service install\|status\|uninstall` | PostgreSQL과 앱을 Windows 서비스로 등록·상태 보기·등록 지우기 |
| `pos update [--check]` | 새 버전 확인 → 앱 멈춤 → 백업 → `scoop update pos --global` → DB 구조 변경 → 다시 시작 |
| `pos backup` | 지금 바로 백업(매일 밤 백업과 같은 폴더·암호) |
| `pos start` | API 서버 시작(DB 변경이 남아 있으면 시작하지 않음), 매일 밤 백업 예약 |
| `pos migrate` | DB 구조 변경 적용 |
| `pos create-manager --login <계정>` | 관리직 계정 만들기 |
| `pos whois <tailnet IP>` | 그 주소의 기기·계정 확인 |
| `pos decrypt-backup <백업 파일>` | 백업을 암호로 풀어 `pg_restore`용 파일로 |
| `pos import-legacy <내보낸 폴더>` | 예전 앱에서 내보낸 데이터를 빈 DB에 옮기기([`docs/migration.md`](docs/migration.md)) |
| `pos verify-legacy <내보낸 폴더>` | 옮긴 데이터를 내보낸 파일과 맞춰 보기 |
| `pos legacy-fake <폴더> [--demo]` | 연습용 가짜 내보내기 폴더 만들기(`--demo`: 화면을 두루 볼 시험용 합성 데이터, [`docs/try-on-windows.md`](docs/try-on-windows.md)) |

메인 PC 설치·백업 되살리기·업데이트는 [`docs/install.md`](docs/install.md)에 있습니다. GitHub Releases의 `.exe` 설치 파일로 깔거나 Scoop으로 깔 수 있습니다.

## 데이터 원칙

- 앱은 스스로 데이터를 지우지 않습니다. 지울 때가 된 것은 관리직에게 알리고, 관리직이 확인하고 실행합니다.
- 저장소에는 실제 데이터·비밀값을 넣지 않습니다. 테스트는 가짜 데이터만 씁니다.
