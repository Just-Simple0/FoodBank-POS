# 개발 안내

코드를 고치거나 `pos` 명령을 찾아볼 때 보는 문서입니다. 설계는 [design.md](design.md), 작업 규칙은 [AGENTS.md](../AGENTS.md), 메인 PC 설치·운영은 [install.md](install.md)에 있습니다. 개발자가 시험 PC에 깔아 합성 데이터로 화면을 보는 순서는 [try-on-windows.md](try-on-windows.md)에 있습니다.

## 준비

Node.js 22.22 이상과 PostgreSQL 16이 필요합니다.

```powershell
npm install
copy .env.example .env      # 값 채우기
npm run build                # 화면(web/dist)과 서버를 빌드
npm run pos -- migrate
npm run pos -- create-manager --name 이름   # PIN은 물어봅니다
npm run pos -- start         # http://127.0.0.1:3000/
```

## 가짜 데이터로 화면 보기

실제 데이터 없이 화면을 확인할 때는 데모 서버를 씁니다. 로컬 PostgreSQL에 임시 DB를 만들어 가짜 계정·기기·고객·상품을 넣고, 끝내면 지웁니다. 개발 PC에서만 켜세요(`DATABASE_URL`이 정해져 있으면 켜지지 않아요).

```powershell
npm run build -w web
$env:TEST_DATABASE_URL = "postgres://postgres:암호@127.0.0.1:5432/postgres"
npm run demo -w server       # http://127.0.0.1:3100/__demo 에서 누구로 들어갈지 고르기(다른 PC는 http://localhost:3101)
```

화면을 고치면서 바로 보려면 데모 서버를 켜 둔 채 `npm run dev:web`을 씁니다. http://127.0.0.1:5173/__demo 에서 누구로 들어갈지 고르면 `/api`는 데모 서버로 넘어갑니다. 다른 곳으로 넘기려면 `POS_DEV_API`를 정합니다.

## 테스트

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
| `pos import-legacy <내보낸 폴더>` | 예전 앱에서 내보낸 데이터를 빈 DB에 옮기기([`migration.md`](migration.md)) |
| `pos verify-legacy <내보낸 폴더>` | 옮긴 데이터를 내보낸 파일과 맞춰 보기 |
| `pos legacy-fake <폴더> [--demo]` | 연습용 가짜 내보내기 폴더 만들기(`--demo`: 화면을 두루 볼 시험용 합성 데이터, [`try-on-windows.md`](try-on-windows.md)) |

메인 PC 설치·백업 되살리기·업데이트는 [`install.md`](install.md)에 있습니다. GitHub Releases의 `.exe` 설치 파일로 깝니다.
