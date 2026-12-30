# 옮기는 날 순서표

메인 PC에 FoodBank POS를 깔고 예전 앱의 자료를 옮기는 날, 위에서 아래로 따라 하는 순서입니다. 까닭과 자세한 설명은 [설치 안내](install.md)와 [예전 앱 데이터 옮기기](migration.md)에 있습니다.

- 회색 칸의 명령은 **관리자 권한 PowerShell**에 그대로 붙여 넣습니다. 시작 메뉴에서 PowerShell을 오른쪽 클릭 → **관리자 권한으로 실행**. PowerShell ISE는 쓰지 않습니다.
- 막히면 화면을 사진으로 찍고 거기서 멈춥니다. **8번(다 맞음)을 보기 전에는 예전 앱이 그대로 있으니** 언제든 예전 앱으로 돌아갈 수 있습니다. 예전 앱에서는 읽기만 합니다.

## 가기 전에

- [ ] 예전 앱의 **승인 대기를 모두 처리**합니다. 남은 것은 옮기면서 "취소됨"이 됩니다.
- [ ] 예전 앱의 Google Cloud 콘솔에서 이 일에만 쓸 **서비스 계정**을 만듭니다. 역할은 **Cloud Datastore 뷰어** 하나만. 키는 아직 받지 않습니다.
- [ ] Firebase 콘솔 → Firestore → **사용량**에서 하루 읽기가 보통 몇 회인지 봅니다(5번에서 씁니다).
- [ ] 챙길 것: 메인 PC의 Windows 관리자 암호, 백업용 외장 디스크(NTFS), 종이와 펜, Tailscale에 쓸 사무실 계정, 예전 앱의 Google 계정(2단계 인증할 휴대폰까지)
- [ ] 첫 책임자가 그 자리에 있을 수 있는 시간인지 봅니다(PIN을 직접 정합니다).

**영업 중에 하는 날의 흐름**: 1~5번은 직원이 예전 앱을 쓰는 동안 합니다. **6번부터 8번까지는 창구를 멈춥니다.** 자료가 만 건이 넘어도 명령이 도는 시간은 몇 분이고, 눈으로 보는 것까지 20분쯤 잡습니다. 그동안 온 고객은 **종이에** 이름, 생년월일, 드린 물품과 수를 적고, 9번에서 새 앱에 기록합니다. 그날 아침 예전 앱에 적은 제공은 새 앱에서도 오늘 기록으로 보이고, 이번 달에 또 받지 못하게 막는 것에도 들어갑니다.

**무료 요금제의 읽기 한도**: 하루 5만 회이고, 태평양 시각 자정에 풀립니다. 한국 시각으로 겨울(11~3월)에는 **오후 5시**, 여름에는 오후 4시입니다. 그래서 오전에 하면 **전날 오후 5시부터 쓴 것**이 함께 셉니다.

- 세어 보기(5번)는 몇십 회, 내보내기(6번)는 **문서 하나에 한 번** 읽습니다. 5번의 합계가 내보낼 때 쓰는 횟수입니다.
- 내보내기는 이어서 할 수 없습니다. 다시 하면 합계만큼 처음부터 또 읽습니다.
- 한도를 다 쓰면 내보내기뿐 아니라 예전 앱도 풀리는 시각까지 멈출 수 있습니다. 유료(Blaze) 요금제면 멈추지 않고 넘은 만큼 요금이 붙습니다.

## 1. 메인 PC 보기

- [ ] **관리자 계정으로** Windows에 로그인합니다. 직원 계정에서 관리자 암호만 넣지 마세요(Tailscale이 엇갈립니다).
- [ ] 외장 디스크를 꽂고 드라이브 글자를 봅니다(아래에서는 `E:`).
- [ ] Windows 보안 → 앱 및 브라우저 컨트롤 → 스마트 앱 컨트롤 설정 → **끔**. 깐 뒤에도 다시 켜지 않습니다. 켜면 재부팅한 뒤 앱이 안 켜질 수 있습니다.

- [ ] 설정 → 시간 및 언어 → 날짜 및 시간에서 **자동으로 시간 설정**을 켜고, 표준 시간대를 **서울**로 둡니다. 제공 날짜와 매일 밤 백업이 이 시계를 씁니다.

<!-- step:look -->
```powershell
Get-Date; (Get-TimeZone).Id
(Get-MpComputerStatus).SmartAppControlState
Get-NetTCPConnection -State Listen -LocalPort 5432,3000,3001 -ErrorAction SilentlyContinue
```

- [ ] 시각이 맞고 `Korea Standard Time`, `Off`가 차례로 나오면 됩니다. 그 아래에 무엇이 더 나오면 다른 프로그램이 그 자리를 쓰는 것이니 사진을 찍고 멈춥니다.

## 2. 설치

- [ ] `https://github.com/Just-Simple0/FoodBank-POS/releases/latest`에서 두 파일을 받습니다: `FoodBankPOS-Setup-<버전>.exe`, `FoodBankPOS-migration-<버전>.zip`
- [ ] `.exe`를 더블클릭합니다. "Windows의 PC 보호"가 나오면 **추가 정보 → 실행**.
- [ ] 첫 책임자의 이름과 PIN을 넣습니다.
- [ ] "매일 밤 백업"에서 **외장 디스크의 폴더**(`E:\FoodBankPOS-backup`)로 바꿉니다. 그냥 **다음**을 누르면 메인 PC 안에 저장되어, 메인 PC가 고장 나면 백업도 함께 잃습니다. 네트워크 폴더(NAS)는 쓰지 않습니다.
- [ ] 이 PC 준비 → **절전 끄기**, **Tailscale 설치**, **다른 PC에서도 쓰기**를 고릅니다. 화면대로 로그인하고 관리 콘솔에서 켭니다. 여기가 가장 오래 걸립니다. 안 되면 **나중에 할게요**로 넘기고, 옮기기를 끝낸 뒤 `pos prepare`로 이어서 합니다.
- [ ] **자동 백업 암호를 종이에 적습니다.** 다시 볼 수 없습니다.
- [ ] **마침**을 누르고 3분 뒤, **새로 연** 관리자 PowerShell에서:

<!-- step:status -->
```powershell
pos service status
```

- [ ] 서비스 둘이 실행 중이고 "마지막 자동 백업"이 성공이면 됩니다.
- [ ] 앱에서 책임자로 들어가 관리 → 알림 맨 위 **프로그램 버전**의 **지금 확인**을 누릅니다. **최신이에요**가 나오면 나중에 업데이트를 받을 수 있습니다.

> **옮기기가 끝날 때까지(8번) 고객, 상품, 창구를 눌러 보지 않습니다.** 하나라도 넣으면 옮기기가 막히고, 화면에서 지워도 풀리지 않습니다. 직원과 다른 PC도 9번에서 만듭니다.

## 3. 옮길 자리 만들기

<!-- step:folder -->
```powershell
mkdir C:\pos-move
icacls C:\pos-move /inheritance:r /grant:r "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F"
tar -xf (Get-Item "$HOME\Downloads\FoodBankPOS-migration-*.zip" | Sort-Object LastWriteTime | Select-Object -Last 1).FullName -C C:\pos-move
dir C:\pos-move\tool
```

- [ ] `export.mjs`가 보이면 됩니다. 이 폴더는 관리자만 열 수 있습니다.

## 4. 키 받기

- [ ] Google Cloud 콘솔 → 서비스 계정 → 키 → 키 추가 → **JSON**. 받은 파일 말고 다른 `.json`이 다운로드 폴더에 없는지 봅니다.

<!-- step:key -->
```powershell
Move-Item (Get-Item "$HOME\Downloads\*.json").FullName C:\pos-move\key.json
icacls C:\pos-move\key.json /reset
```

## 5. 세어 보기

<!-- step:count -->
```powershell
cd C:\pos-move\tool
$node = "C:\Program Files\FoodBankPOS\node\node.exe"
$env:GOOGLE_APPLICATION_CREDENTIALS = "C:\pos-move\key.json"
& $node export.mjs --count
```

- [ ] 첫 줄의 **Firebase 프로젝트**가 예전 앱의 것인지 봅니다. 고객 수도 예전 앱과 견줍니다.
- [ ] **합계 + 이미 쓴 읽기**(Firebase 콘솔 → Firestore → 사용량, 오전이면 전날 오후 5시부터)가 **4만보다 적으면** 바로 6번으로 갑니다. 더 많으면 한도가 풀리는 오후 5시 뒤에 6번을 합니다. 합계만으로 5만이 넘으면(무료 요금제) 내보내지 말고 멈춥니다.
- [ ] "이 도구가 모르는 컬렉션"이 나오면 사진을 찍고 멈춥니다.

## 6. 내보내기

여기서부터 8번까지 창구를 멈춥니다. 온 고객은 종이에 적습니다.

- [ ] **모두 예전 앱을 닫게 합니다.** 지금부터 예전 앱에 적은 것은 옮겨지지 않습니다.
- [ ] 그날 아침에 들어온 **승인 대기까지 모두 처리**합니다.
- [ ] **예전 앱에 쓰지 못하게 막습니다.** Firebase 콘솔 → Firestore → **규칙**에서:
  1. 지금 있는 규칙을 **모두 복사해 메모장에 붙여 넣고** `원래-규칙.txt`로 바탕 화면에 저장합니다. 물러날 때 꼭 씁니다.
  2. [읽기만 되는 규칙](../tools/migration/firestore-readonly.rules)을 모두 복사해 바꿔 넣고 **게시**합니다. 로그인과 보는 것은 그대로 되고, 적는 것만 막힙니다.
  3. 예전 앱에서 고객 하나의 비고를 고쳐 봅니다. 저장되지 않으면 됩니다(1분쯤 걸릴 수 있습니다).

<!-- step:export -->
```powershell
cd C:\pos-move\tool
$node = "C:\Program Files\FoodBankPOS\node\node.exe"
$env:GOOGLE_APPLICATION_CREDENTIALS = "C:\pos-move\key.json"
& $node export.mjs --out C:\pos-move\legacy-export
```

- [ ] "저장한 곳"이 나오면 됩니다. 도중에 끊기면 `Remove-Item -Recurse C:\pos-move\legacy-export`로 지우고 다시 합니다. "한도를 다 쓴 것"이라고 나오면 다시 하지 말고 "물러나기"대로 규칙을 되돌린 뒤, 오후 5시가 지나 6번부터 다시 합니다.

## 7. 앱 멈추고 옮기기

<!-- step:backup -->
```powershell
Stop-Service FoodBankPOS
pos backup
```

- [ ] 화면에 나온 백업 파일 이름(`foodbank-pos-manual-….posbak`)을 적어 둡니다. 되돌릴 때 씁니다.

<!-- step:import -->
```powershell
cd C:\pos-move
pos import-legacy C:\pos-move\legacy-export
```

- [ ] 몇 분 동안 아무것도 안 나올 수 있습니다. 창을 닫지 마세요. 실패하면 아무것도 들어가지 않으니 까닭을 보고 같은 명령을 다시 합니다.
- [ ] "확인할 것"은 고치거나 넣지 않은 것의 개수입니다. 사진을 찍어 두고 나중에 봅니다([뜻](migration.md#9-보고서의-확인할-것)). 전화·생년월일을 다 읽지 못한 고객은 적힌 그대로 비고에 `[예전 앱에 적힌 것]`으로 남습니다.

## 8. 맞춰 보기

<!-- step:verify -->
```powershell
pos verify-legacy C:\pos-move\legacy-export
```

- [ ] **"모두 맞아요"** → 앱을 켜고, 고객 몇 명과 최근 제공 내역을 예전 앱과 눈으로 견줍니다.

<!-- step:start -->
```powershell
Start-Service FoodBankPOS
```

- [ ] **"다름"이 하나라도 있으면** 앱을 켜지 말고 아래 "물러나기"로 갑니다.

- [ ] 바로 백업합니다. 자동 백업은 새벽 2시에 처음 돕니다.

<!-- step:after -->
```powershell
pos backup
```

- [ ] 고객 화면 위에서 상태를 **전체**로 바꾸고, 검색에 **예전 앱에 적힌**을 넣습니다. 나온 고객은 전화, 생년월일, 성별, 상태를 다 읽지 못한 사람이니(상태를 못 읽으면 "중단"으로 들어갑니다), 비고를 보고 고친 뒤 그 줄을 지웁니다. 예전 앱을 볼 수 있는 동안 하는 것이 쉽습니다. 번호를 정할 수 없으면 비고에 그대로 둡니다.

## 9. 직원과 다른 PC

- [ ] 창구를 다시 엽니다. 종이에 적어 둔 고객을 메인 PC의 창구에서 먼저 기록합니다.
- [ ] 관리 → 직원에서 직원마다 이름, 역할, 임시 PIN을 만듭니다. 예전 계정은 목록에 나오지 않습니다.
- [ ] 관리 → PC에서 PC마다 등록 링크를 만들어 그 PC에서 엽니다. 링크는 10분 동안 한 번만 됩니다. 다른 PC 주소가 아직 꺼져 있으면 `pos prepare`를 먼저 합니다.
- [ ] 다른 PC에서 직원이 자기 PIN으로 바꾸고 제공 기록을 하나 해 봅니다.
- [ ] 메인 PC를 한 번 다시 시작해 앱이 저절로 켜지는지 봅니다.
- [ ] **이제부터 새 앱만 씁니다.** 예전 앱은 볼 수만 있게 둡니다(6번의 규칙 그대로).
- [ ] 첫날 일을 마치면 `pos backup`을 한 번 더 합니다.

## 10. 지우기

`legacy-export`에는 고객 정보가 암호 없이 들어 있습니다. **8번의 비고까지 다 고친 뒤에** 지웁니다. 그 전에는 지우지 않습니다. 관리자만 열 수 있는 폴더라 며칠 두어도 됩니다. Firebase의 자료는 새 앱을 며칠 써 보고 문제가 없을 때까지 지우지 않습니다.

<!-- step:clean -->
```powershell
mkdir C:\ProgramData\FoodBankPOS\legacy
Copy-Item C:\pos-move\legacy-import-report.json, C:\pos-move\legacy-export\stats_daily.jsonl C:\ProgramData\FoodBankPOS\legacy
cd C:\
Remove-Item -Recurse -Force C:\pos-move
```

- [ ] Google Cloud 콘솔에서 **키와 서비스 계정을 지웁니다.**
- [ ] 다운로드 폴더의 키와 휴지통에 남은 것이 없는지 봅니다.
- [ ] 백업 암호 종이를 메인 PC와 떨어진 곳에 둡니다.

## 물러나기

"다름"이 나왔거나 그날 끝내지 못하면 **예전 앱을 그대로 계속 씁니다.** 예전 앱의 자료는 바뀐 것이 없습니다.

- [ ] 규칙을 바꿨으면 **먼저 되돌립니다.** Firebase 콘솔 → Firestore → 규칙에 `원래-규칙.txt`를 모두 붙여 넣고 **게시**합니다. 안 하면 예전 앱에 아무것도 적을 수 없습니다. 예전 앱에서 하나 고쳐 저장되는지 봅니다.
- [ ] 새 앱은 켜지지 않게 해 둡니다.

<!-- step:hold -->
```powershell
Stop-Service FoodBankPOS
Set-Service FoodBankPOS -StartupType Manual
```

- [ ] 맞춰 보기 화면을 사진으로 찍습니다(개수와 번호만 나오고 고객 정보는 없습니다).
- [ ] 고객 정보가 든 폴더를 지웁니다: `Remove-Item -Recurse -Force C:\pos-move\legacy-export`

급하면 여기까지만 하고 가도 됩니다. 다시 옮기는 날에는 새 앱을 옮기기 전으로 되돌리고 5번부터 다시 합니다.

되돌리기: 아래를 붙여 넣은 **같은 창**에서 [설치 안내의 "백업 되살리기"](install.md#백업-되살리기) 블록을 붙여 넣습니다. `$backup`에는 7번에서 적어 둔 `foodbank-pos-manual-….posbak`을 넣습니다. 그 뒤에 새로 생긴 백업은 옮긴 뒤의 것이라 고르면 안 됩니다.

<!-- step:passwords -->
```powershell
$e = Get-Content C:\ProgramData\FoodBankPOS\pos.env -Encoding UTF8
$env:PGPASSWORD = ([uri](($e -match '^DATABASE_URL=') -replace '^DATABASE_URL=')[0]).UserInfo.Split(':')[1]
$env:POS_BACKUP_PASSWORD = (($e -match '^BACKUP_PASSWORD=') -replace '^BACKUP_PASSWORD=')[0]
```

"되살렸어요"가 나오면 창을 닫고, 옛 보고서를 지우고, 다시 저절로 켜지게 합니다. **7번을 하기 전에 물러났으면** 옮긴 것이 없으니 되돌리기는 건너뛰고 아래만 합니다.

<!-- step:again -->
```powershell
Remove-Item C:\pos-move\legacy-import-report.json -ErrorAction SilentlyContinue
Set-Service FoodBankPOS -StartupType Automatic
Start-Service FoodBankPOS
```
