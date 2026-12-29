# 시험 PC에 깔아 보기 (개발자용)

실제 메인 PC가 아닌 개발자 PC(Windows 10/11 64비트)에 .exe로 설치하고, 지어낸 합성 데이터를 넣어 화면을 두루 확인하는 순서입니다. 실제 고객 데이터는 쓰지 않습니다.

## 준비

- 관리자 권한이 있는 Windows 계정.
- Tailscale은 없어도 됩니다. 설치 마법사가 아직 첫 책임자의 Tailscale 로그인 계정을 묻는데, 이름@도메인 모양이면 됩니다(예: `manager@example.com`). 이름을 적으면 그 이름으로 책임자가 만들어집니다.
- 이 PC에서 이미 PostgreSQL(5432 포트)이나 다른 프로그램(3000 포트)이 돌고 있으면 처음 설정이 멈춥니다. 그때는 아래 2번의 안내대로 포트를 바꿔 다시 합니다.
- 백업을 둘 빈 폴더를 하나 만들어 둡니다(예: `C:\FoodBankPOS-test-backup`).
- 예전 버전을 깔아 둔 PC(Scoop으로 깔았거나, 설정 파일에 `IDENTITY_MODE=serve`가 남았거나, `tailscale serve`를 켜 둔 PC)는 [설치 안내의 "예전 설정에서 옮기기"](install.md#예전-설정에서-옮기기)를 먼저 따릅니다. 앱이 "예전 serve 방식 설정"이나 "HOST는 127.0.0.1로 두세요" 안내를 보이며 시작하지 않으면 그 경우입니다.

## 1. 설치 파일 받기

아직 정식 릴리스가 없으니 CI가 만든 설치 파일을 받습니다. 저장소에 접근할 수 있는 GitHub 계정이 필요합니다.

1. 저장소의 **Actions → CI**에서 `main` 브랜치의 가장 최근 성공한 실행을 엽니다(PR의 설치 파일을 시험하려면 그 PR의 실행).
2. 아래 **Artifacts**의 `FoodBankPOS-Setup-<커밋>`을 받아 압축을 풉니다. 14일이 지나면 지워지니, 그때는 그 실행을 다시 돌립니다(Re-run jobs).
3. 받은 파일이 온전한지 보려면 PowerShell에서 `Get-FileHash .\FoodBankPOS-Setup-<버전>.exe`를 실행해 같은 이름의 `.sha256` 파일 내용과 견줍니다.

`gh`를 쓴다면:

```powershell
gh run list -R Just-Simple0/FoodBank-POS --workflow CI --branch main --status success --limit 1
gh run download <실행 번호> -R Just-Simple0/FoodBank-POS --pattern "FoodBankPOS-Setup-*"
```

## 2. 시험 설치와 처음 설정

시험용 합성 데이터는 **시험 설치**에만 들어갑니다. 실제 메인 PC도 데이터를 옮기기 전에는 DB가 비어 있고 이름(`foodbank_pos`)도 같아서, 설치할 때 일부러 시험 설치로 표시해 둔 PC에만 넣게 했습니다.

1. 설치 파일이 있는 폴더에서 PowerShell을 열고 `/TESTINSTALL=1`을 붙여 실행합니다. 마법사 제목에 "(시험 설치)"가 보이면 맞습니다. "Windows의 PC 보호" 창이 뜨면 **추가 정보 → 실행**을 누릅니다(코드 서명이 없어서).

```powershell
.\FoodBankPOS-Setup-<버전>.exe /TESTINSTALL=1
```

2. 마법사에 Tailscale 로그인 계정과 이름, 1번에서 만든 백업 폴더를 적습니다.
3. 검은 창이 열려 처음 설정을 합니다. 끝에 "시험 설치예요"와 **백업 암호**가 나오면 암호를 적어 두고 Enter를 누릅니다.
4. 새로 연 **관리자 권한 PowerShell**에서:

```powershell
pos service status
```

이어서 첫 책임자의 임시 PIN을 만듭니다.

```powershell
pos reset-pin
```

이 PC의 브라우저에서 `http://localhost:3000/`을 열어 이름을 고르고 그 PIN을 넣습니다. 열리지 않으면 `C:\ProgramData\FoodBankPOS\logs`의 앱 로그를 보세요.

처음 설정이 "포트를 이미 쓰고 있어요"로 멈췄다면 아무것도 만들지 않은 채 멈춘 것입니다. 관리자 권한 PowerShell에서 `pos setup --service --test-install --pg-port 5433`처럼 다른 포트로 다시 합니다(앱 포트는 `--port 3010`). `--test-install`을 빼면 실제 설치로 만들어져 합성 데이터를 넣을 수 없습니다. 설정은 끝나고 서비스 등록만 안 됐다면 마법사가 그렇게 알려 주니 `pos service install`만 하면 됩니다(시험 표시는 이미 설정 파일에 있어요). 설정 파일을 쓴 뒤 DB 준비에서 멈췄다면 창의 안내대로 폴더를 치운 뒤 처음부터 다시 합니다.

## 3. 합성 데이터 넣기

화면에서 고객이나 상품을 만들기 **전에** 합니다. 이미 고객·상품·제공 기록이 하나라도 있으면 넣지 않습니다. 관리자 권한 PowerShell에서:

```powershell
pos legacy-fake C:\temp\fbpos-demo --demo
pos import-legacy C:\temp\fbpos-demo --demo --report C:\temp\fbpos-demo-report.json
pos verify-legacy C:\temp\fbpos-demo
```

- `import-legacy`가 DB 이름을 물으면 `foodbank_pos`를 입력합니다. 다르게 입력하면 넣지 않습니다.
- "시험 설치가 아니라 넣지 않았어요"가 나오면 `/TESTINSTALL=1` 없이 설치한 것입니다. 5번처럼 데이터까지 지우고 2번부터 다시 합니다.
- `verify-legacy`가 "모두 맞아요"로 끝나면 됩니다. 브라우저를 새로 고칩니다.
- 실제 메인 PC는 시험 설치로 만들지 않으니 넣기가 거부됩니다. 시험 PC에서도 넣은 뒤에는 그 DB로 실제 이전을 할 수 없고, 지우려면 5번처럼 지우고 다시 설치해야 합니다.

들어가는 것(모두 지어낸 값입니다. 전화는 쓰이지 않는 `010-0000-xxxx`, 주소는 `가상로`, 메일은 `example.com`, 바코드는 매장 내부용 `200` 대역):

| 항목 | 내용 |
|---|---|
| 고객 | 150명(지원 138명, 중단 12명). 생년월일·성별·지역(가동~마동)·이용자 구분·분류·연락처, 일부는 보조 번호와 메모 |
| 상품 | 9개 분류 43개(쌀·곡류, 면류, 통조림, 조미료·소스, 즉석식품, 생활용품, 위생용품, 간식, 음료) |
| 분류 정책 | 7개. 쌀·곡류 1개, 면류 3개, 간식은 같은 점수끼리 2개 등. 음료는 꺼 둠 |
| 제공 기록 | 넣는 날 기준 지난 다섯 달과 이번 달(오늘까지), 약 490건. 한 번에 30점 이하, 고객마다 한 달에 한 번, 일부는 생명사랑 |
| 예전 계정 | 시험 책임자 1명과 시험 직원 3명. 기록을 잇는 데만 쓰여 접속할 수 없고 계정 목록에도 보이지 않습니다 |
| 승인 요청 | 1건(옮기면서 '취소됨'으로 닫힘) |

## 4. 확인할 것

- **들어가기**: 이름을 고르고 임시 PIN을 넣으면 새 PIN을 정하라고 하고, 책임자 메뉴가 보입니다. 5번 틀리면 잠기는지(`pos reset-pin`으로 풉니다), **잠금**과 손대지 않을 때 저절로 잠기는지 봅니다.
- **오늘**: 이번 달 숫자와 방문 추이 그래프에 여러 달 치가 보입니다.
- **고객**: 이름·생년월일로 찾기, 상세의 방문·제공 내역, 추가·수정, 엑셀로 올리기. 이번 달 이미 받은 고객은 제공 대기에 추가되지 않습니다.
- **창구**: 고객을 대기에 넣고 상품을 담아 제공하기. 분류 정책 한도와 30점 한도에서 막히는지, 교환이 되는지.
- **상품**: 찾기·추가·수정, 분류 정책 바꾸기.
- **기록**: 기간별 숫자가 오늘 화면과 맞는지.
- **관리**: 직원, PC, 승인 요청(취소됨 1건), 알림, 데이터 관리, 감사 기록('예전 앱' 꼬리표). 알림의 **프로그램 버전**은 정식 릴리스가 없어 "확인하지 못했어요"로 나오는 게 맞습니다.
- **운영**: `pos backup`으로 백업이 1번 폴더에 생기는지, `Restart-Service FoodBankPOS`나 PC를 다시 켠 뒤 앱이 저절로 다시 뜨는지(`pos service status`).
- **담당자 화면**은 관리 → 직원에서 담당자를 추가하고, 잠근 뒤 그 직원으로 들어가 봅니다.

## 5. 지우기

1. Windows **설정 → 앱**에서 FoodBank POS를 제거합니다. 서비스와 프로그램 파일이 지워지고, 데이터는 남습니다.
2. 데이터까지 지우려면 관리자 권한 PowerShell에서:

```powershell
Remove-Item -Recurse -Force C:\ProgramData\FoodBankPOS
Remove-Item -Recurse -Force C:\temp\fbpos-demo, C:\temp\fbpos-demo-report.json, C:\FoodBankPOS-test-backup
```

`C:\ProgramData\FoodBankPOS`를 지운 뒤에는 다시 설치하면 처음부터 시작합니다.
