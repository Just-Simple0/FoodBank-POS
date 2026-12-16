# 설계

예전 클라우드(Firebase) 기반 POS를 사무실 PC 한 대에서 도는 로컬 웹앱으로 옮긴다. 이 문서는 새 앱의 결정 사항을 모은 것이다.

## 1. 구조

```
직원 PC (Windows, Tailscale 로그인)
  └─ 브라우저 ──tailnet(HTTPS)──▶ 서버 PC: tailscale serve
                                        └▶ 127.0.0.1:3000  Node API (+ 화면 정적 파일)
                                              └▶ 127.0.0.1:5432  PostgreSQL
```

- 서버 PC: 사무실에 늘 켜 둔 Windows PC. PostgreSQL·API·Tailscale을 Windows 서비스로 등록해 부팅 때 자동 실행.
- API와 DB는 127.0.0.1에서만 듣는다. 밖에서는 `tailscale serve`로만 들어온다.
- 화면(React) 빌드 결과는 API 서버가 같은 주소에서 내보낸다(CORS 불필요).
- 직원 접속: 서버 운영자의 tailnet에서 서버 기기를 각 직원의 Tailscale 계정에 공유한다. 공유받은 사람은 그 기기 하나에만 닿는다.

## 2. 로그인과 기기

### 신원
- 별도 비밀번호·OAuth·세션 없음. 요청마다 Tailscale로 사람과 기기를 확인한다.
- 접속한 기기의 tailnet IP를 `tailscale whois --json <ip>`로 조회해 기기(노드 StableID)와 계정(LoginName)을 얻는다. Windows에서는 `tailscale.exe`가 LocalAPI를 불러 준다. 결과는 30초 캐시.
- 태그가 붙은 기기는 받지 않는다(태그 기기는 사람 계정이 없음).

### 두 가지 방식 (`IDENTITY_MODE`)
Serve가 접속 IP를 앱에 넘겨주는지는 공식 문서에 없다. 서버 PC에서 `tools/serve-check.mjs`로 확인하고 고른다.

| | serve (기본) | direct (대안) |
|---|---|---|
| 앱이 듣는 곳 | 127.0.0.1 | 서버 PC의 tailnet IP |
| 기기 IP | Serve가 붙인 `X-Forwarded-For`의 **마지막** 항목 | 소켓 상대 주소 |
| 계정 | whois 계정 = `Tailscale-User-Login` 헤더여야 통과 | whois 계정 |
| HTTPS | Serve가 처리 | 따로 필요(`tailscale cert`) |

- serve 방식에서 `X-Forwarded-For` 앞쪽 항목은 클라이언트가 넣을 수 있으므로 쓰지 않는다. 마지막 항목도 whois 계정이 헤더 계정과 같아야 통과하므로, 다른 사람 기기 주소를 넣어도 막힌다.
- serve 방식에서 127.0.0.1이 아닌 곳에서 온 요청은 거절한다.

### 브라우저를 통한 공격 막기
신원이 쿠키가 아니라 기기에서 오므로, 직원 브라우저에서 열린 다른 사이트가 요청을 보내도 신원이 붙는다. 그래서:
- 읽기(GET) 외의 요청은 JSON 본문(`Content-Type: application/json`)만 받는다. 본문이 없는 요청도 `{}`를 보낸다(415 `JSON_ONLY`). 폼 전송은 JSON을 보낼 수 없고, 다른 사이트의 JSON 요청은 CORS 사전 요청에서 막힌다.
- 브라우저가 `Sec-Fetch-Site`를 보내면 같은 출처(`same-origin`)만 받는다(403 `CROSS_SITE`).
- `Host`는 IP, `localhost`, 점 없는 MagicDNS 이름, `*.ts.net`, `PUBLIC_HOST`만 받는다(421 `BAD_HOST`). 남의 도메인을 127.0.0.1로 돌리는 DNS 리바인딩을 막는다.
- 서버 PC에서 도는 다른 프로그램은 serve 방식의 헤더를 흉내 낼 수 있다. 서버 PC는 관리직만 쓰는 믿는 PC로 둔다.
- 화면 파일(HTML·JS)은 다른 사이트의 링크로도 열린다(`Sec-Fetch-Site` 검사는 `/api`에만). 그래서 화면은 열리자마자 주소나 `#` 뒤 값으로 바꾸는 요청을 보내지 않는다. 바꾸는 일은 모두 사람이 버튼을 눌러야 하고, 되돌리기 어려운 일은 확인 창을 거친다.
- 모든 응답에 CSP(`default-src 'self'`, 외부 스크립트·글꼴 없음, `frame-ancestors 'none'`)와 `X-Frame-Options: DENY`를 붙인다. 글꼴(SUIT, OFL)과 라이브러리는 빌드에 넣어 인터넷 없이도 돈다.

### 화면 (2단계)
- `web/`: Vite + React. 빌드 결과(`web/dist`)를 API 서버가 같은 주소에서 내보낸다. 화면 경로(`/me` 등)를 주소창에 직접 넣어도 열린다. `/assets`의 파일은 이름에 해시가 붙어 오래 캐시하고, `index.html`은 캐시하지 않아 업데이트가 바로 보인다.
- `WEB_DIR`로 다른 빌드 폴더를 줄 수 있다. 그 폴더의 파일은 누구나 받을 수 있으므로 빌드 결과만 든 폴더여야 한다.
- 화면은 `/api/me`의 `state`로 나뉜다. `ok`가 아니면 상태별 안내 화면(승인 대기, 사용 중지, 기기 수 초과, 다른 계정의 기기, 막힌 기기)만 보인다. 승인 대기 중에는 30초마다 다시 확인해 승인되면 저절로 바뀐다.
- 쓰는 중에 API가 계정·기기·신원 오류(예: `DEVICE_BLOCKED`, `IDENTITY_MISMATCH`)로 막으면 `/api/me`를 다시 받아 안내 화면으로 바꾼다. 연결이 잠깐 끊기거나 서버 오류(5xx)일 때는 보던 화면을 그대로 둔다.
- 관리 메뉴는 관리직에게만 보이고, 확인 안 한 알림 수를 1분마다 센다. 숨김은 보조이고 실제로 막는 것은 API다.

### 계정·기기 흐름
1. 처음 보는 계정이 접속 → `users.status = pending`, 접속 기기는 `devices.status = pending`으로 기록, 관리직 알림(`pending_user`). 화면은 "승인 대기".
2. 관리직이 승인하며 역할(`staff` 사무직 / `manager` 관리직)을 정함 → 계정 `active`, 대기 기기는 최대 대수까지 `active`, 알림은 확인 처리.
3. 승인된 계정의 새 기기 → 등록 기기가 3대 미만이면 자동 등록.
4. 이미 3대면 차단(`device_limit`). 기존 기기를 해제해야 한다.
- 본인 해제: 사무직도 자기 기기를 해제할 수 있고, 관리직에게 알림(`device_self_revoked`)이 간다. 지금 쓰는 기기는 해제할 수 없다. 본인이 해제한 기기는 다시 쓰면 자리가 있을 때 다시 등록된다.
- 관리직 해제: 잃어버린 기기를 막는 용도. 그 기기는 관리직이 다시 허용하기 전까지 자동 등록되지 않는다(`device_blocked`, `devices.blocked`).
- 다른 사람 기기 해제·다시 허용, 역할 변경, 사용 중지/재개는 관리직만. 마지막 관리직은 내리거나 중지할 수 없다. 계정 변경은 사용 중인 관리직 행을 id 순서로 먼저 잠가, 두 관리직이 동시에 서로를 내려도 한 명은 남는다.
- 해제·중지는 행을 지우지 않고 상태만 바꾼다. 모든 변경은 `audit_logs`에 남긴다.
- 첫 관리직은 서버 PC에서 `pos create-manager --login <계정>`으로 만든다. 로그인 이름은 대소문자를 가리지 않고 소문자로 저장·비교한다.
- 3대 제한은 계정 행을 잠근 트랜잭션 안에서 센다. 노드 하나에는 해제되지 않은 기기 행이 하나만 있을 수 있다(부분 유니크 인덱스).

### API (1단계)
| 주소 | 누가 | 하는 일 |
|---|---|---|
| `GET /api/health` | 누구나 | 상태 확인(정보 없음) |
| `GET /api/me` | 신원 확인된 모두 | 내 상태(`ok`/`pending_user`/`disabled`/`device_limit`/`device_conflict`/`device_blocked`), 역할, 지금 기기 |
| `GET /api/me/devices` | 승인+등록 | 내 기기 목록 |
| `POST /api/me/devices/:id/revoke` | 승인+등록 | 내 다른 기기 해제(관리직 알림) |
| `GET /api/admin/users?status=` | 관리직 | 계정 목록 |
| `POST /api/admin/users/:id/approve` `{role}` | 관리직 | 첫 접속 승인 |
| `PATCH /api/admin/users/:id` `{role?, status?}` | 관리직 | 역할 변경, 사용 중지/재개 |
| `GET /api/admin/users/:id/devices` | 관리직 | 그 계정의 기기 |
| `POST /api/admin/devices/:id/revoke` | 관리직 | 기기 해제(다시 허용할 때까지 막음) |
| `POST /api/admin/devices/:id/unblock` | 관리직 | 막아 둔 기기 다시 허용 |
| `GET /api/admin/notifications?open=1` | 관리직 | 알림 |
| `POST /api/admin/notifications/:id/resolve` | 관리직 | 알림 확인 처리 |

### 물품 제공·교환 (3단계)
업무 규칙은 예전 POS와 같다. 다만 예전에는 화면에서만 검사하던 것을 서버가 한 트랜잭션 안에서 다시 검사한다. 날짜는 모두 한국 시간(KST) 기준.

- 점수: 합계 = Σ(수량 × 단가). 단가는 0.5점 단위. 30점까지 되고 넘으면 막는다. 점수 계산은 0.1점 정수로 해서 부동소수 오차가 없다.
- 한 달 한 번: 달력 월에 한 번만. 방문표(`visits`)나 제공표(`provisions`) 어느 쪽에든 이번 달 기록이 있으면 막는다(옛 기록이 한쪽에만 있을 수 있어서). 같은 고객을 두 자리에서 동시에 제공하지 않게 고객 행을 잠근다.
- 분류 정책: 분류 모드는 그 분류의 수량 합계, 가격 모드는 그 분류 안 같은 단가끼리의 수량이 한도를 넘으면 경고한다. 꺼진 정책은 무시하고 한도 0은 1로 본다. 막지는 않고 확인을 받는다.
- 생명사랑: 달력 분기에 한 번. 이미 받았으면 확인을 받는다. 점수와 무관.
- 경고가 하나라도 있으면 서버가 `409 CONFIRM_REQUIRED`와 모든 경고를 함께 돌려주고, 화면은 한 번에 묻고 확인 표시를 붙여 다시 보낸다.
- 제공하면 제공 기록(고객 이름·생년월일, 품목 이름·분류·단가 스냅샷), 방문(하루 한 건, 회계연도 3월~2월 `YY-YY`), 감사 기록(번호와 점수만)을 한 트랜잭션으로 남긴다. 단가는 화면이 보낸 값이 아니라 서버의 상품 값을 쓴다.
- 같은 요청이 두 번 와도(두 번 누름, 응답을 못 받아 다시 보냄) 화면이 붙인 요청 번호(`request_id`)로 한 번만 기록한다.
- 교환: 제공한 지 50일 안. 원래 합계 ≤ 새 합계 ≤ 30. 원래 품목은 그때의 단가로, 새로 담은 상품은 지금 단가로 센다. 제공 기록의 품목과 합계를 바꾸고 교환 기록(전후 품목·합계, 처리자)을 남긴다. 방문·생명사랑·제공 시각은 그대로. 그사이 다른 자리에서 바꿨으면(`version`) 막는다.
- 상품 바로 등록: 처음 보는 바코드는 제공 화면에서 바로 등록한다(사무직도 됨). 바코드는 EAN-13 검사, 같은 바코드가 이미 있으면 그 상품을 쓴다.
- 화면: 대기 중인 손님마다 장바구니가 따로 있다(예전의 보류 대신). 바코드나 이름 한 칸으로 담고, 이름 후보가 여럿이면 골라야 담긴다. 되돌리기(Ctrl+Z)·다시 하기(Ctrl+Y), 저장(Ctrl+Enter). 대기 목록은 이 브라우저에 그날만 임시 저장한다(고객 번호와 상품 줄만, 이름·연락처 없음).
- 제공 기록 수정·삭제, 생명사랑 취소는 통계 화면(6·7단계)에서 승인을 거쳐 한다.

### API (3단계)
| 주소 | 누가 | 하는 일 |
|---|---|---|
| `GET /api/customers/search?q=` | 승인+등록 | 지원 중인 고객을 이름 앞부분으로(공백·하이픈·대소문자 무시, 20명까지) |
| `GET /api/customers/:id/provision-status` | 승인+등록 | 고객 정보, 이번 달 방문일, 이번 분기 생명사랑, 지난 제공 |
| `GET /api/products/search?q=` | 승인+등록 | 상품 이름(포함)·바코드(앞부분), 10개까지 |
| `GET /api/products/barcode/:code` | 승인+등록 | 바코드로 상품 하나 |
| `GET /api/products/categories` | 승인+등록 | 분류 목록 |
| `POST /api/products` `{name, category, price, barcode}` | 승인+등록 | 상품 바로 등록 |
| `GET /api/category-policies` | 승인+등록 | 분류 정책 |
| `POST /api/provisions` `{requestId, customerId, items, lifelove, confirm}` | 승인+등록 | 제공 기록 |
| `GET /api/provisions/exchangeable?customerId=` | 승인+등록 | 그 고객의 최근 50일 제공 |
| `POST /api/provisions/:id/exchange` `{version, items, confirm}` | 승인+등록 | 교환 |

## 3. 권한과 승인

- 사무직 변경 중 승인이 필요한 것: 고객 추가·수정·삭제, 고객 엑셀 일괄 업로드, 제공 기록 수정·삭제, 생명사랑 취소.
- 승인 없이 되는 것: 물품 제공, 교환, 상품 등록·수정. 상품 삭제는 관리직만.
- 승인 요청은 처리 후에도 상태(`pending/approved/rejected/cancelled`)로 남긴다. 승인 시 "요청 상태 + 실제 반영 + 감사 로그"를 한 트랜잭션으로.
- 사무직은 `지원` 상태 고객만 보고, 상태·구분·분류 열은 숨긴다. 실제 차단은 API에서.

## 4. 보관과 정리: 자동 삭제 없음

- 앱은 스스로 지우지 않는다. 지울 때가 된 것은 관리직 알림 → 관리직이 확인하고 실행. 실행은 `audit_logs`에 건수만 남긴다.
- 기록 보관 3년: 오늘(KST)에서 3년을 뺀 날 0시보다 앞선 제공·방문·승인·로그 기록이 대상. 관리직 화면에서 표별 건수 미리 보기 → 확인 문구 → 한 트랜잭션.
- 오래된 비활성 고객: 중단·제외·사망이고 마지막 방문(없으면 등록)이 3년보다 앞선 고객 → 관리직이 명단에서 골라 삭제. 남은 기록의 `customer_id`는 NULL.
- 90일 넘게 안 쓴 기기, 3년 넘은 백업 파일도 알림만.
- 알림은 앱 안에서만 보인다(관리직 첫 화면 안내, 메뉴 배지). 메일·메신저로 보내지 않는다. 알림 내용에는 개인정보 없이 건수·기기 이름·id만.

## 5. 서버 PC와 백업

- 절전·최대 절전 끄기, 업데이트 재부팅은 업무 시간 밖, 디스크 암호화(BitLocker) 켜기.
- 매일 밤 `pg_dump`를 암호화해 외장 디스크에. 실패하거나 디스크가 없으면 다음 날 관리직 알림.
- 백업 내보내기: 관리직만, 등록된 본인 기기에서. 내보낼 때 정한 암호로 `pg_dump` 전체를 암호화한 한 파일. 암호는 저장하지 않는다. 복원은 서버 PC의 스크립트로만(앱 화면에 복원 없음). `audit_logs`에 누가·언제·크기, 다른 관리직에게 알림.

## 6. 설치와 업데이트 (Windows)

서버 PC와 직원 PC 모두 Windows. 직원 PC는 Tailscale만 설치하고 브라우저로 접속한다. Tailscale은 공식 설치 파일로 따로 설치한다.

### 1트랙: Scoop (지금부터)
- 공개 Scoop bucket 저장소에 `pos` 매니페스트를 둔다. 매니페스트는 이 저장소의 GitHub Release에 올린 zip(빌드된 서버 + 마이그레이션 + 화면)을 가리킨다.
- 의존: Scoop의 `nodejs-lts`, `postgresql`. `pos`는 `bin` 심(shim)으로 PATH에 잡힌다.
- 설정·데이터는 Scoop 폴더 밖 `%ProgramData%\FoodBankPOS\`(설정 파일 `pos.env`, 백업, 로그)에 둔다. 앱을 지우거나 다시 깔아도 남는다.
- 서비스 등록: `pos service install`(관리자 권한 PowerShell에서 한 번). PostgreSQL은 `pg_ctl register`, 앱은 WinSW 같은 서비스 래퍼로 등록. `pos service status|uninstall`.
- 설치 순서: `scoop bucket add ...` → `scoop install pos` → `pos setup`(DB 만들기, `pos.env` 작성, 마이그레이션, 첫 관리직 계정) → `pos service install` → `tailscale serve --bg 3000`.

### `pos update`
1. 새 버전 확인(GitHub Releases, 공개 저장소라 토큰 불필요).
2. DB 백업(암호화 `pg_dump`, 업데이트 전용 파일).
3. 앱 서비스 중지.
4. 새 버전 받기: Scoop 트랙은 `scoop update pos`, `.exe` 트랙은 설치 파일을 받아 조용히 실행.
5. `pos migrate`.
6. 앱 서비스 시작, `/api/health` 확인.
- 마이그레이션이나 시작이 실패하면 이전 버전으로 되돌리고(`scoop reset pos@이전버전` 등) 2번 백업으로 복원하는 방법을 안내한다. 자동으로 DB를 덮어쓰지 않는다.

### 2트랙: `.exe` 설치 파일 (앱 완성 뒤)
- GitHub Actions에서 설치 파일(Inno Setup 등)을 만들어 Releases에 올린다. 직원들이 익숙한 "다운로드 → 실행" 방식.
- 설치 파일이 Node 런타임과 앱을 함께 넣고, PostgreSQL은 함께 넣거나 설치를 안내하고, 두 서비스 등록과 첫 관리직 계정 입력까지 마법사로 진행한다.
- 코드 서명이 없으면 Windows SmartScreen 경고가 뜬다. 서명 인증서는 비용이 들어 따로 결정.
- 관리직 화면 업데이트 안내: 하루 한 번 GitHub Releases를 확인해 "새 버전 있음"을 관리직에게만 보여 준다. 관리직이 누르면 서비스가 별도 업데이트 프로세스를 띄워 `pos update`와 같은 순서로 진행하고, 재시작 후 결과를 보여 준다. 자동 업데이트는 하지 않는다.

## 7. 진행 순서

1. DB 스키마 + API + 신원/기기 확인, `pos` CLI 뼈대, Serve 시험 도구
2. 앱 틀(레이아웃, 내 정보, 권한 분기, 공통 표·모달·토스트), 승인 대기·차단 화면
3. 물품 제공/교환 ← 지금
4. 고객 관리(엑셀 업로드 포함)
5. 상품, 분류 정책
6. 통계, 엑셀 내보내기
7. 관리자: 승인 큐, 감사 로그, 사용자·기기, 알림, 오래된 기록·고객 정리, 백업 내보내기
8. 대시보드, 내 정보
9. 설치·운영 1트랙: Scoop 매니페스트, `pos setup`, `pos service`, 매일 밤 백업, `pos update`
10. 데이터 이전 후 병행 검증
11. 설치 2트랙: `.exe` 설치 파일, 관리직 화면 업데이트 안내

Scoop 매니페스트와 `pos service`는 실제로 서버 PC에서 써 보며 다듬어야 해서 9단계에 두었다. 앞 단계에서 서버 PC에 먼저 올려 보고 싶으면 9단계를 앞당길 수 있다.
