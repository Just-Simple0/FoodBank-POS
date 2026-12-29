# 시험 PC에 깔아 보기 (개발자용)

실제 메인 PC가 아닌 개발자 PC(Windows 10/11 64비트)에 .exe로 설치하고, 지어낸 합성 데이터를 넣어 화면을 두루 확인하는 순서입니다. 실제 고객 데이터는 쓰지 않습니다.

> **`/TESTINSTALL=1`을 꼭 붙여 설치하세요.** 붙이지 않고 깔면 가짜 자료(합성 데이터)를 넣을 수 없습니다. 이미 그렇게 깐 **시험 PC**라면 아래 ["시험 설치가 아니라 넣지 않았어요"가 나올 때](#시험-설치가-아니라-넣지-않았어요가-나올-때)를 보세요. 다시 깔지 않아도 됩니다.

## 준비

- 관리자 권한이 있는 Windows 계정.
- [Tailscale](https://tailscale.com/download/windows)을 설치하고 로그인합니다. 이 PC의 Tailscale 계정이 앱의 **공용 계정**이 되어, 주소를 열면 직원 고르기와 PIN이 나옵니다. 첫 책임자 계정에는 **이것과 다른 계정**을 적어야 합니다. 같으면 직원 고르기가 나오지 않고 모두 책임자로 들어갑니다. 계정이 하나뿐이면 첫 책임자에 `manager@example.com` 같은 가짜 계정을 적어도 됩니다(책임자도 PIN으로 들어갑니다).
- 이 PC에서 이미 PostgreSQL(5432 포트)이나 다른 프로그램(3000 포트)이 돌고 있으면 처음 설정이 멈춥니다. 그때는 아래 2번의 안내대로 포트를 바꿔 다시 합니다.
- 백업을 둘 빈 폴더를 하나 만들어 둡니다(예: `C:\FoodBankPOS-test-backup`).
- 예전 버전을 깔아 둔 PC(Scoop으로 깔았거나, 설정 파일에 `IDENTITY_MODE=serve`가 남았거나, `tailscale serve`를 켜 둔 PC)는 [설치 안내의 "예전 설정에서 옮기기"](install.md#예전-설정에서-옮기기)를 먼저 따릅니다. 앱이 "예전 serve 방식 설정"이나 "HOST는 127.0.0.1로 두세요" 안내를 보이며 시작하지 않으면 그 경우입니다.

### 스마트 앱 컨트롤이 막을 때

Windows 11의 **스마트 앱 컨트롤**이 켜져 있으면 서명이 없는 이 설치 파일을 막을 수 있습니다. "Windows의 PC 보호"와 달리 **실행** 단추가 없고, 앱 하나만 허용하는 방법도 없습니다([Microsoft 안내](https://support.microsoft.com/en-us/windows/security/threat-malware-protection/smart-app-control-frequently-asked-questions)).

- 켜져 있는지: **설정 → 개인 정보 및 보안 → Windows 보안 → 앱 및 브라우저 컨트롤 → 스마트 앱 컨트롤 설정**. "평가" 상태에서는 막지 않습니다.
- 끄면 이 앱만이 아니라 그 PC 전체의 보호가 꺼집니다. 시험 PC에서만 판단해서 끄고, 시험이 끝나면 앱을 지운 뒤(5번) 다시 켭니다. 앱을 둔 채 켜면 서명 없는 프로그램이 막혀 앱이 안 뜰 수 있습니다.
- 끄기 전에 **Windows 업데이트를 모두 설치**하세요. Microsoft는 최근 업데이트(2026년 3월 KB5079391부터 차례로 배포)에서 Windows를 새로 깔지 않고도 껐다가 다시 켤 수 있게 했다고 안내합니다([업데이트 안내](https://support.microsoft.com/en-us/servicing/os/windows-11/2026/03/march-26-2026-kb5079391-os-builds-26200-8116-and-26100-8116-preview)). 그 전 버전에서는 한 번 끄면 다시 켜지 못할 수 있습니다.
- 실제 메인 PC에서 막히면 끄지 말고 먼저 개발자와 정합니다.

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

2. "첫 책임자"에 내 Tailscale 로그인 계정과 이름, PIN(숫자 6자리)을 적고, "매일 밤 백업"에 1번에서 만든 백업 폴더를 고릅니다.
3. 파일을 다 깔면 같은 창이 이어집니다. 화면 순서는 [메인 PC 준비하기](guide/메인PC.md#2-이어지는-화면-따라-하기)와 같습니다. 시험 PC의 절전을 그대로 두려면 "이 PC 준비"에서 그 칸을 끕니다.
   - Tailscale 계정이 하나뿐이면 "첫 책임자와 같은 계정이에요"가 나옵니다. 그대로 넘어가도 되지만 이 PC에서 직원 고르기와 PIN은 나오지 않습니다.
   - "자동 백업 암호"가 나오면 적어 두고 다음을 누릅니다.
4. 새로 연 **관리자 권한 PowerShell**에서:

```powershell
pos service status
```

앱이 이 PC의 Tailscale 주소에 HTTPS를 직접 엽니다. `https://<이 PC 이름>.<tailnet 이름>.ts.net/`을 이 PC나 같은 Tailscale에 로그인한 태블릿의 브라우저에서 엽니다(이 PC 이름은 Tailscale 창이나 관리 콘솔의 Machines에 나옵니다). 처음 접속하면 기기가 자동으로 등록됩니다. 열리지 않으면 Tailscale 관리 콘솔 → DNS에서 MagicDNS와 HTTPS 인증서가 켜져 있는지, `C:\ProgramData\FoodBankPOS\logs`의 앱 로그에 "HTTPS를 아직 열지 못했어요" 줄이 있는지 보세요. 예전에 `tailscale serve`를 켜 둔 PC라면 `tailscale serve --https=443 --set-path=/ off`로 POS가 쓰던 경로만 먼저 끕니다(같은 443 포트를 씁니다. 443에 다른 Serve 경로가 남으면 `HTTPS_PORT`를 다른 포트로 바꿉니다).

"마무리"가 "포트를 이미 쓰고 있어요"로 멈췄다면 아무것도 만들지 않은 채 멈춘 것입니다. 관리자 권한 PowerShell에서 `pos setup --service --test-install --pg-port 5433`처럼 다른 포트로 다시 합니다(앱 상태 확인 포트는 `--port 3001`). `--test-install`을 빼면 실제 설치로 만들어져 합성 데이터를 넣을 수 없습니다. 그 밖의 까닭으로 멈췄으면 화면에 나온 안내와 명령을 따릅니다. 설정은 끝나고 서비스 등록만 안 됐다면 **다시 하기**나 `pos service install`만 하면 됩니다(시험 표시는 이미 설정 파일에 있어요).

## 3. 합성 데이터 넣기

화면에서 고객이나 상품을 만들기 **전에** 합니다. 이미 고객·상품·제공 기록이 하나라도 있으면 넣지 않습니다. 관리자 권한 PowerShell에서:

```powershell
pos legacy-fake C:\temp\fbpos-demo --demo
pos import-legacy C:\temp\fbpos-demo --demo --report C:\temp\fbpos-demo-report.json
pos verify-legacy C:\temp\fbpos-demo
```

- `import-legacy`가 DB 이름을 물으면 `foodbank_pos`를 입력합니다. 다르게 입력하면 넣지 않습니다.
- "시험 설치가 아니라 넣지 않았어요"가 나오면 `/TESTINSTALL=1` 없이 설치한 것입니다. 바로 아래를 보세요.
- `legacy-fake`가 "비어 있지 않은 폴더라 쓰지 않아요"라고 하면 앞에서 이미 만든 것입니다. 그대로 두고 `import-legacy`부터 이어서 합니다.
- `verify-legacy`가 "모두 맞아요"로 끝나면 됩니다. 브라우저를 새로 고칩니다.
- 실제 메인 PC는 시험 설치로 만들지 않으니 넣기가 거부됩니다. 시험 PC에서도 넣은 뒤에는 그 DB로 실제 이전을 할 수 없고, 지우려면 5번처럼 지우고 다시 설치해야 합니다.

### "시험 설치가 아니라 넣지 않았어요"가 나올 때

**시험 PC에서만 합니다. 실제 메인 PC에서는 절대 하지 마세요.** 가짜 자료가 섞이면 따로 지울 수 없고 실제 자료를 옮기지 못합니다.

1. 관리자 권한 PowerShell에서 `notepad C:\ProgramData\FoodBankPOS\pos.env`를 실행합니다.
2. 맨 아래에 새 줄로 `POS_TEST_INSTALL=1`을 더하고 저장합니다. 다른 줄은 고치지 않습니다(암호가 들어 있으니 화면을 찍어 보내지도 마세요).
3. `import-legacy`부터 다시 합니다. 앱을 다시 시작하지 않아도 됩니다.

### 들어가는 자료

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

- **로그인**: 주소를 열면 직원 고르기가 나오고, 첫 책임자를 골라 설치할 때 정한 PIN을 넣으면 책임자 메뉴가 보입니다.
- **오늘**: 이번 달 숫자와 방문 추이 그래프에 여러 달 치가 보입니다.
- **고객**: 이름·생년월일로 찾기, 상세의 방문·제공 내역, 추가·수정, 엑셀로 올리기. 이번 달 이미 받은 고객은 제공 대기에 추가되지 않습니다.
- **창구**: 고객을 대기에 넣고 상품을 담아 제공하기. 분류 정책 한도와 30점 한도에서 막히는지, 교환이 되는지.
- **상품**: 찾기·추가·수정, 분류 정책 바꾸기.
- **기록**: 기간별 숫자가 오늘 화면과 맞는지.
- **관리**: 사용자 관리, 승인 요청(취소됨 1건), 알림, 데이터 관리, 감사 기록('예전 앱' 꼬리표). 알림의 **프로그램 버전**은 정식 릴리스가 없어 "확인하지 못했어요"로 나오는 게 맞습니다.
- **운영**: `pos backup`으로 백업이 1번 폴더에 생기는지, `Restart-Service FoodBankPOS`나 PC를 다시 켠 뒤 앱이 저절로 다시 뜨는지(`pos service status`).
- **직원과 PIN**: 관리 → 사용자 관리 → **사무실 PC 전용 직원 추가**로 시험 담당자를 만들고 **잠금**을 누릅니다. 그 직원을 골라 임시 PIN으로 들어가면 새 PIN을 정하라고 합니다. 5번 틀리면 잠기는지, 손대지 않을 때 저절로 잠기는지 봅니다. **담당자 화면**(관리 메뉴가 없고 승인 요청을 보냄)도 이 직원으로 봅니다.
- **다른 사무실 PC**: Windows PC가 한 대 더 있으면 바탕화면의 `직원PC-준비.cmd`를 옮겨 [사무실 PC 준비하기](guide/직원PC.md)대로 합니다. 이 PC와 같은 Tailscale 계정으로 로그인하면 승인 없이 직원 고르기가 나와야 합니다. 이미 다른 계정으로 로그인된 PC에서는 지금 계정을 보여 주고 바꿀지 묻는지 봅니다.
- **본인 계정(선택)**: 다른 Tailscale 계정의 기기로 보려면 관리 콘솔에서 이 PC를 그 계정에 공유하고, 접속한 뒤 사용자 관리에서 승인합니다. 계정이 하나뿐이면 넘어갑니다.

## 5. 지우기

1. Windows **설정 → 앱**에서 FoodBank POS를 제거합니다. 서비스와 프로그램 파일이 지워지고, 데이터는 남습니다.
2. 데이터까지 지우려면 관리자 권한 PowerShell에서:

```powershell
Remove-Item -Recurse -Force C:\ProgramData\FoodBankPOS
Remove-Item -Recurse -Force C:\temp\fbpos-demo, C:\temp\fbpos-demo-report.json, C:\FoodBankPOS-test-backup
```

`C:\ProgramData\FoodBankPOS`를 지운 뒤에는 다시 설치하면 처음부터 시작합니다.
