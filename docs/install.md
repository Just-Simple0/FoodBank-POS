# 메인 PC 설치·운영 안내

사무실 메인 PC(Windows) 한 대에 FoodBank POS를 설치하고, 매일 자동 백업과 업데이트를 하는 방법입니다. 메인 PC는 서버를 겸하면서 여러 직원이 업무를 보는 PC입니다. 다른 PC에는 아무것도 설치하지 않습니다.

컴퓨터에 익숙하지 않은 분은 인쇄해서 옆에 두고 따라 할 수 있는 쉬운 설명서를 보세요: [메인 PC 준비하기](guide/메인PC.md), [다른 PC에서 쓰기](guide/직원PC.md). 이 문서는 운영자·개발자용으로 자세히 적은 것입니다.

설치는 GitHub Releases의 **설치 파일(.exe)** 로 합니다. 마법사가 처음 설정과 서비스 등록, 다른 PC에서 쓸 준비까지 하고, 업데이트도 책임자 화면에서 누르면 됩니다. 예전 버전에서 Scoop으로 깔았거나 `tailscale serve`를 쓰던 PC는 아래 "예전 설정에서 옮기기"를 먼저 보세요.

개발자가 메인 PC가 아닌 시험 PC에 깔아 합성 데이터로 화면을 확인하는 순서는 [시험 PC에 깔아 보기](try-on-windows.md)에 있습니다. 거기서 쓰는 시험 설치(`/TESTINSTALL=1`, `pos setup --test-install`)는 실제 메인 PC에서 쓰지 마세요.

아래 명령은 모두 **관리자 권한 PowerShell**에서 실행합니다(시작 메뉴에서 PowerShell을 오른쪽 클릭 → 관리자 권한으로 실행).

## 준비

아래에서 절전 끄기와 Tailscale 준비는 설치 마법사가 화면에서 대신 합니다. 직접 해 두었으면 저절로 넘어갑니다.

- 절전·최대 절전을 끄고, Windows 업데이트 재부팅은 업무 시간 밖으로 정하세요.
- 디스크 암호화(BitLocker)를 켜세요.
- 설정 → 시간 및 언어 → 날짜 및 시간에서 **자동으로 시간 설정**을 켜고 표준 시간대를 **서울**로 두세요. 제공 날짜와 자동 백업이 이 PC의 시계를 씁니다.
- Windows 보안 → 앱 및 브라우저 컨트롤 → **스마트 앱 컨트롤**을 끄세요. 코드 서명이 없어 켜져 있으면 막힙니다. 깐 뒤에도 다시 켜지 마세요. 재부팅한 뒤 앱이 켜지지 않을 수 있습니다.
- 관리자 계정으로 Windows에 로그인해서 설치하세요. 직원 계정에서 관리자 암호만 넣고 깔면 Tailscale이 엇갈립니다.
- 자동 백업을 받을 외장 디스크를 꽂아 두세요. 드라이브 문자가 바뀌지 않게 정해 두면 좋습니다(예: `E:`).

### 다른 PC에서 쓰려면: Tailscale

Tailscale은 **메인 PC에만** 깔고, 다른 PC가 여는 앱 주소(`https://<메인 PC 이름>.<tailnet 이름>.ts.net/`)를 만드는 데만 씁니다. 직원의 이름이나 PIN과는 상관없습니다. 없어도 메인 PC에서는 그대로 쓸 수 있습니다.

- [Tailscale](https://tailscale.com/download/windows)을 공식 설치 파일로 설치하고 로그인하세요. 한 사람이 나가도 이어 쓸 수 있게 사무실에서 함께 관리하는 계정이 좋습니다.
- [Tailscale 관리 콘솔](https://login.tailscale.com/admin/dns) → DNS에서 **MagicDNS**와 **HTTPS 인증서**를 켜세요.
- **Funnel을 허용하세요.** 앱 주소를 인터넷에 여는 기능입니다([Tailscale 문서](https://tailscale.com/docs/features/tailscale-funnel)). 마법사나 `pos prepare`가 허용하는 페이지를 열어 줍니다. Funnel을 켜고 지키는 일은 앱이 하니 `tailscale funnel` 명령을 직접 칠 필요는 없습니다.
- **Run unattended를 켜세요.** Windows의 Tailscale은 기본으로 로그인한 Windows 사용자 안에서 돌아, 그 사람이 로그아웃하거나 PC가 다시 시작되면 끊깁니다. 마법사가 로그인 뒤에 켭니다. 직접 하려면 Tailscale 아이콘 → Preferences → **Run unattended**, 또는 `tailscale set --unattended=true`. 켠 Windows 계정이 이 PC의 Tailscale 설정을 갖게 되어 다른 계정에서는 바꿀 수 없으니 관리자 계정에서 켜세요([Tailscale 문서](https://tailscale.com/docs/how-to/run-unattended)).
- **노드 키 만료를 끄세요.** 기기 로그인(노드 키)은 기본 **180일** 뒤 만료되고, 그러면 다른 PC에서 접속하지 못합니다. 관리 콘솔 → [Machines](https://login.tailscale.com/admin/machines) → 메인 PC 줄의 ⋯ → **Disable key expiry**.

### 마법사를 못 쓸 때(pos prepare)

마법사에서 건너뛴 것을 이어서 하거나 마법사 없이 깔았을 때 관리자 권한 PowerShell에서 `pos prepare`를 합니다. `pos setup`도 맨 앞에서 1~5를 합니다. 이미 된 것은 건너뛰고, 절전 끄기와 Tailscale 설치, 앱 주소 열기는 `y`를 눌렀을 때만 합니다.

1. 절전·최대 절전(전원에 꽂혀 있을 때) 끄기
2. Tailscale이 없으면 설치: winget의 `Tailscale.Tailscale`, 안 되면 pkgs.tailscale.com의 공식 MSI를 받아 Tailscale Inc. 서명을 확인한 뒤 설치합니다. 서명이 다르면 설치하지 않습니다.
3. 로그인 화면을 열고 기다린 뒤 Run unattended 켜기
4. MagicDNS와 HTTPS 인증서: 꺼져 있으면 관리 콘솔의 DNS 페이지를 열고 기다립니다.
5. 노드 키 만료: 켜져 있으면 관리 콘솔의 Machines 페이지를 열고 기다립니다.
6. 다른 PC에서 쓰기: Funnel을 허용하는 페이지를 열고, 앱 주소를 연 뒤 답하는지 봅니다.

끝내지 못한 것이 있어도 설치는 이어지고, 남은 일을 화면에 보여 줍니다. 조용한 설치(`/VERYSILENT`), 업데이트, 입력을 받을 수 없는 창에서는 아무것도 묻거나 바꾸지 않습니다.

## 설치 파일(.exe)로 설치

1. [Releases](https://github.com/Just-Simple0/FoodBank-POS/releases/latest)에서 `FoodBankPOS-Setup-<버전>.exe`를 받습니다. 같은 이름의 `.sha256`과 맞춰 보려면 PowerShell에서 `Get-FileHash .\FoodBankPOS-Setup-<버전>.exe`.
2. 실행합니다. 코드 서명이 없어 "Windows의 PC 보호" 창이 뜨면 **추가 정보 → 실행**을 누르세요. 관리자 권한을 묻습니다.
3. 마법사에 첫 책임자의 이름과 PIN(숫자 6자리, 두 번), 자동 백업 폴더(외장 디스크 권장)를 적습니다.
4. 파일을 깐 뒤 같은 창에서 이어집니다: 이 PC 준비(절전 끄기, Tailscale 설치, 다른 PC에서도 쓰기) → Tailscale 로그인 → 관리 콘솔에서 켤 것 → 마무리(아래 "처음 설정(pos setup)"과 "서비스 등록"의 일). 로그인은 건너뛸 수 있고, 그래도 설치는 끝납니다.
5. **자동 백업 암호**가 나오면 종이에 적어 안전한 곳에 두고 **종이에 적었어요**를 누르세요. 암호는 이 화면과 설정 파일(`pos.env`)에만 있습니다.
6. **마침**을 누르면 `http://127.0.0.1:3000/`이 열립니다. 바탕화면에도 FoodBank POS 바로가기가 생깁니다.

- 프로그램은 `C:\Program Files\FoodBankPOS`, 설정·데이터·백업·로그는 `C:\ProgramData\FoodBankPOS`에 있습니다. `pos` 명령도 PATH에 올라가 관리자 권한 PowerShell에서 그대로 쓸 수 있습니다(설치 직후 새로 연 창에서).
- Node.js·PostgreSQL 16·WinSW가 함께 들어 있어 따로 깔 것이 없습니다. PostgreSQL에 필요한 Visual C++ 런타임은 PC에 없거나 오래됐을 때만 설치 중에 함께 깝니다. 깔지 못하면 프로그램 파일을 바꾸지 않고 멈추고, Windows를 다시 시작해야 하면 다시 시작한 뒤 설치 파일을 다시 실행하라고 알립니다. 함께 넣은 프로그램과 라이선스는 설치 폴더의 `THIRD-PARTY.txt`에 있습니다.
- 처음 설정이 도중에 멈추면 화면에 까닭이 나옵니다. 고친 뒤 **다시 하기**를 누르거나, 화면이 알려 준 명령을 관리자 권한 PowerShell에서 합니다. 설정은 끝나고 서비스 등록만 안 됐다면 `pos service install`, 그 밖에는 `pos setup --service`입니다. 만들다 만 설정 파일과 데이터 폴더는 지우지 않고 이름에 `.failed-<시각>`을 붙여 둡니다.
- 설정을 시작하기 전에 **그만두기**를 누르면 프로그램 파일만 깔립니다. 설치 파일을 다시 실행하면 처음부터 이어집니다.
- 조용히 실행(`/VERYSILENT`)하면 파일만 깔고 처음 설정은 하지 않습니다.
- 이미 설치된 PC에서 설치 파일을 다시 실행하면 거절합니다. 업데이트는 아래 "업데이트"를 보세요. 마무리 도중 전원이 나가 서비스가 등록되지 않은 PC면 거절하지 않고 서비스 등록부터 이어서 합니다. 첫 책임자나 백업 암호를 확인해야 하면 마지막 화면의 **남은 일**에 나옵니다.
- `C:\ProgramData\FoodBankPOS` 폴더를 관리자가 아닌 계정이 미리 만들어 두었으면 그 안의 것을 쓰지 않고 멈춥니다. FoodBank POS를 처음 까는 PC면 그 폴더의 이름을 바꾸고 다시 하세요.

## 처음 설정(pos setup)

마법사가 대신 실행합니다. 마법사 없이 조용히 깔았거나(`/VERYSILENT`) 처음 설정이 도중에 멈췄을 때 직접 실행합니다.

```powershell
pos setup --name 이름 --backup-dir E:\FoodBankPOS-backup
```

- `--name`: 첫 책임자의 이름. 빼면 물어봅니다. PIN은 명령에 적지 않고 물어보면 넣습니다(화면에 보이지 않음). 물어볼 수 없는 창이면 PIN 없이 만들고, 나중에 `pos reset-pin`으로 정합니다.
- `--backup-dir`: 자동 백업 폴더(외장 디스크 권장, 네트워크 폴더는 안 됨). **폴더를 미리 만들어 두세요.** 빼면 메인 PC 안(`%ProgramData%\FoodBankPOS\backups`)에 둡니다. 이름에 따옴표나 `#`은 쓸 수 없습니다.
  - 다른 폴더(외장 디스크 포함)의 권한은 앱이 바꾸지 않습니다. 직원의 표준 계정이 백업 파일을 지울 수 있는지 폴더 속성 → 보안에서 보고, 지울 수 있으면 Administrators와 SYSTEM만 남기세요. 외장 디스크가 exFAT면 권한을 걸 수 없으니 NTFS로 포맷하거나 디스크를 따로 보관하세요.
- 포트를 바꿔야 하면 `--pg-port`(PostgreSQL, 기본 5432), `--port`(앱, 기본 3000).

하는 일:

1. `%ProgramData%\FoodBankPOS\`를 만들고 관리자 권한과 SYSTEM만 읽을 수 있게 막습니다(설치하는 동안만 설치한 계정도 씁니다). 안의 것까지 주인을 Administrators로 바꿉니다.
2. 이 앱 전용 PostgreSQL 데이터 폴더(`pgdata`)를 만들고, 이 PC 안(127.0.0.1)에서만 접속을 받게 합니다.
3. 앱 계정(`pos`)과 DB(`foodbank_pos`)를 만들고, 설정 파일 `pos.env`를 씁니다. DB 관리자(`postgres`) 암호는 어디에도 남기지 않습니다.
4. DB 구조를 적용하고 첫 책임자 계정을 만듭니다.

마지막에 **자동 백업 암호**를 한 번 보여 줍니다(마법사로 깔면 마법사 화면에만). 1번 폴더에서 설치한 계정의 권한을 빼지 못하면 암호는 보여 주되 실패로 끝나고, `pos service install`이 등록 전에 다시 막아 봅니다(막지 못하면 등록하지 않음). 설정이 중간에 멈춰도 그 권한은 빼고 끝나며, 그것마저 안 되면 따로 알려 줍니다. 종이에 적어 메인 PC와 떨어진 곳에 보관하세요. 메인 PC가 망가지면 이 암호 없이는 백업을 풀 수 없습니다.

## 서비스 등록

마법사(`pos setup --service`)가 이어서 실행합니다. 직접 할 때는:

```powershell
pos service install
```

- PostgreSQL(`FoodBankPOS-PostgreSQL`)과 앱(`FoodBankPOS`)이 Windows 서비스로 등록되고, PC를 켜면 자동으로 시작합니다. 앱은 비정상으로 끝나면 다시 시작합니다. PostgreSQL에도 같은 복구 설정을 걸어 보고, 걸지 못하면 화면에 알려 줍니다(서비스 관리자의 복구 탭에서 정할 수 있습니다).
- 두 서비스는 SYSTEM 계정으로 돌고, 설치 폴더(`C:\Program Files\FoodBankPOS`)의 프로그램만 씁니다. 등록하기 전에 그 폴더를 관리자와 SYSTEM만 고칠 수 있게 막고, 막지 못하면 등록하지 않습니다.
- 두 서비스 모두 이 PC 안(127.0.0.1)에서만 열려 Windows 방화벽은 열지 않습니다. 예전 버전이 만든 규칙(`FoodBankPOS-HTTPS`)이 있으면 설치하거나 업데이트할 때 지웁니다.
- 앱 로그: `%ProgramData%\FoodBankPOS\logs\`
- 상태 보기: `pos service status`(두 서비스 상태, 앱 응답, 마지막 자동 백업)

## 메인 PC에서 열기

바탕화면의 **FoodBank POS**를 열거나 메인 PC의 브라우저에서 `http://127.0.0.1:3000/`을 엽니다(`pos.env`의 `PORT`를 바꿨으면 그 번호). 메인 PC는 등록할 것이 없습니다. 이 주소는 메인 PC 안에서만 열립니다. `localhost`로 열어도 이 주소로 넘어갑니다. 크롬이나 엣지에서 `localhost` 주소를 앱으로 설치해 두었다면 지우고 이 주소에서 다시 설치하세요.

이름을 고르고 설치할 때 정한 PIN을 넣습니다. PIN 없이 설정했거나 잊었으면 관리자 권한 PowerShell에서 임시 PIN을 만듭니다.

```powershell
pos check-manager                # 들어갈 수 있는 책임자(PIN 있음)가 있는지 봅니다
pos reset-pin                    # 책임자를 고르면 임시 PIN을 한 번 보여 줍니다
pos create-manager --name 이름   # 책임자를 더 만들 때(PIN을 물어봅니다)
```

임시 PIN으로 들어가면 자기 PIN으로 바꾸게 됩니다. 책임자가 혼자인데 PIN을 잊었거나 5번 틀려 잠겼을 때도 메인 PC의 관리자 권한 PowerShell에서 `pos reset-pin`으로 임시 PIN을 만듭니다.

## 다른 PC에서 쓰는 앱 주소

다른 PC가 여는 앱 주소는 **기본으로 꺼져 있습니다**. 마법사의 **다른 PC에서도 쓰기**나 `pos prepare`에서 켭니다. 켜고 끄기만 하려면:

```powershell
pos public-access on     # 열기
pos public-access off    # 닫기. 다른 PC에서는 바로 못 씁니다
```

- 설정 파일의 `PUBLIC_ACCESS=on|off`에 적고 앱을 다시 시작합니다. 끈 것은 앱이 저절로 켜지 않습니다.
- 켜 두면 앱이 30초마다 보고, 끊겼으면 다시 엽니다. 앱을 멈추거나 업데이트하는 동안에는 닫혀 있다가, 앱이 켜지면(PC를 켤 때도) 저절로 다시 열립니다.
- 켜 둔 뒤에 Tailscale 관리 콘솔에서 HTTPS나 Funnel 허용을 끄면 관리 → PC에 까닭이 나옵니다. `pos prepare`로 다시 허용하세요.
- `pos public-access off`가 "다른 Funnel이 열려 있어"라고 하면 앱이 켠 것이 아닌 설정이 443번에 남아 있는 것입니다. `tailscale funnel status`로 보고, 쓰지 않는 것이면 끄세요.
- **Tailscale 계정이나 메인 PC의 이름을 바꾸면 앱 주소도 바뀝니다.** 앱은 새 주소로 저절로 옮겨 가지만, 다른 PC는 옛 주소로 들어올 수 없고 새 주소에서 다시 등록해야 합니다. 되도록 바꾸지 마세요.
- 이 PC에서 `tailscale serve`나 `tailscale funnel`로 443번에 다른 것을 열어 두었으면 앱이 덮어쓰지 않고 열지 않습니다. `tailscale serve status`로 확인하세요.
- 3000번은 메인 PC 안에서만 쓰는 포트입니다. `tailscale serve`(`--tcp` 포함)나 `tailscale funnel`로 잇지 마세요. 이으면 관리 → PC에 **위험**으로 나옵니다.
- 처음 여는 이름은 인터넷에 퍼지는 데 10분쯤 걸릴 수 있습니다.

## 직원과 PC

- **직원 추가**: 책임자가 관리 → 직원에서 이름, 역할, 임시 PIN(숫자 6자리)으로 만들고 PIN을 직접 알려 줍니다. 직원은 처음 들어올 때 자기 PIN으로 바꿉니다.
- **이름이 바뀌었거나 그만두었을 때**: 직원의 판에서 이름을 바꾸면 지난 기록도 새 이름으로 보입니다. 잠깐 쉬면 **사용 중지**, 다시 오면 **사용 재개**를 누릅니다. 그만두었거나 잘못 추가했으면 **삭제**합니다. 삭제는 되돌릴 수 없고, 지난 기록에는 이름이 남습니다.
- **다른 PC**: 책임자가 만든 등록 링크를 그 PC에서 한 번 열거나 등록 번호를 넣으면 등록됩니다. 설치할 것도 Tailscale 계정도 없습니다([다른 PC에서 쓰기](guide/직원PC.md)). 등록할 때 **여러 직원**이 쓰는지 **책임자만** 쓰는지 고르고, 나중에 PC의 판에서 바꿀 수 있습니다. 브라우저 기록을 지웠거나 PC를 바꿨으면 그 PC의 판에서 **다시 등록**을 누릅니다. 잃어버렸거나 안 쓰는 PC는 관리 → PC에서 중지하거나 삭제합니다.
- **잠금**: 다 쓰면 화면의 **잠금**을 누릅니다. 손대지 않으면 담당자는 10분, 책임자는 5분 뒤 저절로 잠깁니다. 잠기기 30초 전에 위쪽에 알림이 뜨고, 마우스를 움직이거나 아무 키나 누르면 이어서 쓸 수 있습니다. 잠긴 뒤 같은 직원이 다시 들어오면 보던 화면과 적던 내용이 그대로 나옵니다. PIN을 5번 틀리면 그 직원은 틀린 그 PC에서만 잠기고(다른 PC에서는 그대로 쓸 수 있습니다) 책임자에게 알림이 가니, 본인이 맞으면 **잠금 풀기**나 새 임시 PIN을 줍니다.
- **Windows 계정**: 메인 PC에서 직원은 표준 계정(관리자 아님)으로 씁니다. 관리자 계정과 암호는 운영자만 압니다. 설정 파일(DB 암호, 백업 암호)·데이터와 메인 PC 안의 백업 폴더(`C:\ProgramData\FoodBankPOS`)는 관리자와 SYSTEM만 읽을 수 있어, 표준 계정으로는 열리지 않습니다.

## 예전 설정에서 옮기기

새 버전은 `.exe` 설치 파일로만 깔고, 앱은 메인 PC 안(127.0.0.1)에만 엽니다. 그 전에 깐 시험 PC에는 아래 중 하나가 남아 있을 수 있습니다. 모두 관리자 권한 PowerShell에서 하고, 설정 파일은 `C:\ProgramData\FoodBankPOS\pos.env`입니다(관리자 권한 메모장으로 엽니다).

### Tailscale 계정으로 들어가던 버전에서 업데이트했을 때

업데이트하면 다른 PC에서 쓰던 예전 주소로는 바로 열리지 않습니다. 직원 PC에 깔았던 Tailscale과 `직원PC-준비.cmd`는 이제 쓰지 않으니 지워도 됩니다. 고객, 상품, 기록과 직원의 PIN은 그대로입니다.

1. 메인 PC에서 `http://127.0.0.1:3000/`을 엽니다. PIN이 있는 직원은 이름을 고르고 하던 대로 넣습니다.
2. 책임자에게 PIN이 없으면 `pos reset-pin`으로 만듭니다.
3. 승인을 기다리던 계정과 사무실 공용 계정은 사용 중지로 바뀌어 있습니다. 더 쓸 사람은 관리 → 직원에서 다시 사용하게 하고 임시 PIN을 줍니다. 안 쓰는 것은 삭제해도 됩니다.
4. 다른 PC에서도 쓰려면 `pos prepare`를 하고, PC마다 등록합니다(위 "직원과 PC").

`pos.env`의 `HTTPS_PORT`, `MAX_DEVICES_PER_USER`, `PUBLIC_HOST`, `PUBLIC_URL` 줄은 이제 앱이 보지 않습니다. 남아 있어도 됩니다.

### serve 설정이 남아 있을 때(`IDENTITY_MODE=serve`)

앱이 시작하지 않고 로그(`C:\ProgramData\FoodBankPOS\logs`)와 `pos` 명령에 "예전 serve 방식 설정(IDENTITY_MODE=serve)이 남아 있어요"가 나옵니다. `pos service install`도 같은 안내를 보이고 등록하지 않습니다.

1. `pos.env`에서 `IDENTITY_MODE=serve` 줄을 지우고 저장합니다(`HOST`는 `127.0.0.1` 그대로).
2. `tailscale serve status`로 지금 켜 둔 Serve를 보고, POS가 쓰던 경로(`https://…ts.net/` → `http://127.0.0.1:3000`) 하나만 `tailscale serve --https=443 --set-path=/ off`로 끕니다. `tailscale serve reset`이나 `--set-path` 없는 `off`는 다른 서비스까지 끊으니 쓰지 마세요.
3. `pos service install`과 `Restart-Service FoodBankPOS`를 차례로 실행합니다.
4. 메인 PC에서 `http://127.0.0.1:3000/`이 열리는지 봅니다.

### HOST에 Tailscale 주소를 적은 예전 direct 설정일 때

`pos.env`에 `HOST=<메인 PC의 tailnet IP>`가 있으면 앱이 시작하지 않고 "HOST는 127.0.0.1로 두세요"가 나옵니다.

1. `pos.env`의 `HOST`를 `127.0.0.1`로 바꿉니다. `IDENTITY_MODE=direct` 줄은 그대로 둬도 되고 지워도 됩니다.
2. `Restart-Service FoodBankPOS`를 실행하고 메인 PC에서 `http://127.0.0.1:3000/`이 열리는지 봅니다.
3. 손으로 만든 방화벽 규칙(`PORT` 번호를 직접 연 규칙)이 있으면 지웁니다.

### Scoop으로 깔았을 때

Scoop 설치는 더 이상 쓰지 않습니다. 새 버전은 Scoop으로 받을 수 없고, 설치 파일은 Scoop 설치가 남은 PC에서 멈춥니다. 시험 PC라면 데이터를 백업해 두고 새로 까는 것이 가장 간단합니다. Scoop의 PostgreSQL은 설치 파일의 PostgreSQL 16과 큰 버전이 다를 수 있어, 데이터 폴더를 그대로 넘겨 쓰지 않습니다.

1. 아무것도 지우기 전에, `pos backup`이 실제로 쓰는 `pg_dump`(설정 파일의 `PG_DUMP_BIN`, 없으면 PATH의 것)의 버전을 봅니다.
   ```powershell
   $line = Select-String -Path C:\ProgramData\FoodBankPOS\pos.env -Pattern '^PG_DUMP_BIN=' | Select-Object -First 1
   $dumpBin = if ($line) { $line.Line.Substring(12).Trim() } else { (Get-Command pg_dump).Source }
   & $dumpBin --version
   ```
   **17 이상이면 여기서 멈추고 개발자에게 알려 주세요.** 그 버전으로 받은 백업은 새 설치의 PostgreSQL 16으로 되살릴 수 없습니다. Scoop 설치는 그대로 둡니다. 16 이하면 다음으로 갑니다.
2. 남길 데이터가 있으면 `pos backup`으로 백업하고, 그 파일과 백업 암호(`pos.env`의 `BACKUP_PASSWORD`)를 따로 적어 둡니다.
3. `pos service uninstall` — 서비스 등록을 지웁니다(데이터는 남김).
4. `scoop uninstall -g pos`. 이 앱 때문에 깐 `postgresql`, `nodejs-lts`, `winsw`도 다른 곳에 쓰지 않으면 `scoop uninstall -g`로 지웁니다.
5. `C:\ProgramData\FoodBankPOS` 폴더를 다른 이름으로 바꾸거나 다른 곳으로 옮깁니다(설치 파일이 새 데이터 폴더를 만들 수 있게). 백업 파일이 그 안에 있다면 먼저 꺼내 둡니다.
6. `tailscale serve`를 켜 두었다면 깔기 전에 위 "serve 설정이 남아 있을 때"의 2처럼 POS가 쓰던 경로만 끕니다. 그다음 위 "설치 파일(.exe)로 설치"대로 새로 깝니다.
7. 2에서 받은 백업을 되살리려면 아래 "백업 되살리기"를 따라 합니다(`decrypt-backup`은 2에서 적어 둔 암호를 묻습니다). Scoop 도구는 지웠으니 설치 파일이 둔 도구를 씁니다(그 절의 `$pg`).
8. 되살린 데이터가 화면에 보이는지 확인한 뒤에 5에서 옮긴 예전 폴더를 지웁니다.

## 매일 자동 백업

- 매일 정한 시각(한국 시간, 처음에는 02:00)에 DB 전체를 암호화해 백업 폴더에 `foodbank-pos-nightly-YYYYMMDD-HHmm.posbak`로 남깁니다. 같은 분에 또 받으면(수동 백업 등) 기존 파일을 덮어쓰지 않고 `-2`, `-3`을 붙입니다. 10분마다 할 때인지 보므로 몇 분 늦게 시작할 수 있습니다. 메인 PC가 그 시각에 꺼져 있었으면 켜진 뒤 한 번 따라잡습니다.
- 다 쓴 파일은 다시 풀어 확인한 뒤에만 이름을 붙입니다. 실패하면 쓰다 만 파일(`.part`)을 지웁니다. 다만 정전처럼 PC가 갑자기 꺼지면 `.part`가 남을 수 있고, 같은 이름으로 다시 백업할 때 알림이 뜹니다. 그 `.part`는 지워도 됩니다.
- 백업이 1시간 안에 끝나지 않으면(디스크가 멈춤 등) 그만두고 실패로 남깁니다.
- 실패하면(외장 디스크가 빠짐 등) 책임자 화면에 알림이 뜹니다. 백업 폴더는 앱이 만들지 않습니다. 디스크를 다시 꽂고 `pos backup`으로 바로 한 번 백업한 뒤 알림을 확인하세요.
- 오래된 자동 백업은 앱이 정리합니다. 최근 30일 치는 모두 두고, 그 전은 1년까지 매달 하나씩만 남깁니다. 새 백업을 확인까지 마친 뒤에만 지우고, 지우지 못하면 책임자 화면에 알림이 뜹니다. 더 오래 두고 싶은 날의 백업은 다른 폴더에 복사해 두세요.
- `pos backup`이나 화면에서 직접 받은 백업과 업데이트 전 백업은 앱이 지우지 않습니다. 백업 폴더에 3년 지난 것이 있으면 알림만 띄우니, 필요 없으면 직접 지우세요.
- 지금 바로 백업: `pos backup`
- 시각은 책임자가 관리 → 데이터 관리의 **매일 자동 백업**에서 바꿉니다. 앱을 다시 시작하지 않아도 되고, 누가 언제 바꿨는지 감사 기록에 남습니다. 메인 PC가 켜져 있는 시각으로 정하세요.
  - 바꾼 날에도 백업이 빠지지 않습니다. 이미 지난 시각으로 바꿨고 오늘 백업이 아직 없으면 10분 안에 한 번 합니다. 바로 앞 12시간 안에 오늘 백업을 했으면 되풀이하지 않고 내일부터 새 시각에 합니다.
  - 화면에서 한 번도 바꾸지 않았으면 `pos.env`의 `BACKUP_AT`(없으면 `02:00`)을 씁니다. 화면에서 바꾼 뒤에는 `BACKUP_AT`을 고쳐도 바뀌지 않습니다.
- 마지막 결과는 그 카드와 책임자의 오늘 화면에 같은 줄로 보입니다. 정한 시각에서 30분이 지나도 백업을 시작하지 못했으면 놓쳤다고 나옵니다.

## 업데이트

서버가 하루 한 번 새 버전을 확인해 책임자 화면에 **새 버전** 알림을 띄웁니다. 자동으로 바꾸지는 않습니다.

1. 손님 응대가 없을 때 관리 → 알림 맨 위의 **프로그램 버전**에서 **<버전>으로 업데이트**를 누르고 한 번 더 확인합니다.
2. 몇 분 동안 모든 PC에서 앱이 멈췄다가 다시 켜집니다. 화면에 결과가 나옵니다.

메인 PC에서 바로 해도 됩니다(관리자 권한 PowerShell):

```powershell
pos update --check     # 새 버전이 있는지만
pos update             # 업데이트
```

순서: 새 버전의 설치 파일을 받아(`.sha256`으로 확인) 이 PC에서 켜지는지 본 뒤 → 앱 서비스 멈춤 → 업데이트 전 백업(`foodbank-pos-update-….posbak`) → PostgreSQL 멈춤 → 새 설치 파일을 조용히 실행 → PostgreSQL 시작 → DB 구조 변경 적용 → 앱 서비스 시작·응답 확인. 도중에 실패하면 깔 때 남겨 둔 지금 버전의 설치 파일로 되돌리고, 새 버전이 DB 구조를 바꿔 놓았으면 DB도 업데이트 전 백업으로 되돌린 뒤 책임자 알림 **업데이트 실패**를 남깁니다. 도중에 PC가 꺼지면 다시 켤 때 저절로 이어서 하고, 터미널 창을 닫았으면 `pos update`를 다시 실행하면 이어서 합니다. 화면에서 띄운 업데이트의 기록은 `C:\ProgramData\FoodBankPOS\logs\update-<시각>.log`에 있습니다.

- 앱을 먼저 멈추는 것은 백업 뒤에 들어온 기록이 업데이트 전 백업에서 빠지지 않게 하려는 것입니다. 서비스가 아니라 `pos start`로 직접 띄운 창이 있으면(설정한 주소와 이 PC 안 주소 모두 확인) 업데이트하지 않으니 그 창을 먼저 닫으세요. 백업이 실패하면 설치 파일을 실행하지 않고 앱을 다시 켭니다. 업데이트 전에 앱이 멈춰 있었다면 멈춘 채로 둡니다.
- 업데이트하는 동안에는 메인 PC를 끄지 마세요. 꺼졌다면 다시 켜고 몇 분 기다리면 이어서 끝냅니다(기록은 `C:\ProgramData\FoodBankPOS\logs\update-resume-<시각>.log`).
- DB를 되돌리기 전에 새 버전이 바꾼 DB도 백업 폴더에 `foodbank-pos-update-….posbak`로 한 번 더 남깁니다. 저절로 되돌리지 못하면 아래 되살리기 방법으로 업데이트 전 백업을 되살리세요. 명령이 그 방법을 화면에 함께 보여 줍니다.
- "Windows가 설치 파일을 켜지 못하게 막았어요"가 나오면 앱은 그대로입니다. Windows 보안 → 앱 및 브라우저 컨트롤 → 스마트 앱 컨트롤과 백신을 확인하세요.
- 업데이트한 뒤 들어올 수 있는 책임자가 없으면(PIN이 없음) `pos migrate`와 `pos update`가 `pos reset-pin`을 하라고 알려 줍니다.
- 새 버전이 쓰던 DB는 예전 버전으로 열지 않습니다. 앱이 시작하지 않고 로그에 까닭이 남습니다. 업데이트가 실패한 때는 앱이 스스로 되돌리고, 그 밖의 경우에는 새 버전을 다시 깔거나 업데이트 전 백업을 되살리세요.
- 화면에서 띄운 업데이트가 진행 중이면 `pos update`는 아무것도 바꾸지 않고 끝나니, 끝난 뒤 다시 하세요(반대로 `pos update`가 도는 동안에는 화면에서 누를 수 없습니다).
- 확인을 끄려면 `pos.env`에 `UPDATE_CHECK=off`를 넣고 `Restart-Service FoodBankPOS`.
- PostgreSQL은 큰 버전(16)이 바뀌지 않습니다. 설치 파일에는 16의 작은 버전만 들어갑니다.

## 백업 되살리기

앱 화면에는 되살리기가 없습니다. 메인 PC의 관리자 권한 PowerShell에서:

아래 블록은 `& {`부터 `}`까지 한 번에 붙여 넣습니다. 쓸 도구와 파일을 먼저 확인하고, 앱이 멈춘 것을 확인한 뒤에만 DB를 건드립니다. 한 단계라도 실패하면 거기서 멈추고, DB는 그 단계 전 그대로입니다. 되살릴 백업 파일 경로만 바꾸세요.

```powershell
& {
  $ErrorActionPreference = "Stop"   # 한 단계라도 오류가 나면 그 자리에서 멈춘다
  $pg = "C:\Program Files\FoodBankPOS\pgsql\bin"   # 설치 파일이 둔 PostgreSQL 도구(다른 폴더에 깔았다면 그 폴더\pgsql\bin)
  $backup = "E:\FoodBankPOS-backup\foodbank-pos-nightly-20261217-0200.posbak"
  $dump = "$env:USERPROFILE\Documents\foodbank-restore.dump"
  # DB를 건드리기 전에 쓸 도구와 파일이 모두 있는지 본다(pos가 없다고 나오면 새 PowerShell 창을 관리자 권한으로 열고 다시).
  $pos = (Get-Command pos).Source
  foreach ($f in "$pg\psql.exe", "$pg\pg_restore.exe", $backup) { if (-not (Test-Path $f)) { throw "$f 파일이 없어요. 경로를 확인하세요. DB는 그대로예요." } }
  if (Test-Path $dump) { throw "$dump 파일이 이미 있어요. 예전에 풀어 둔 파일이니 지우거나 옮긴 뒤 다시 하세요." }
  Stop-Service FoodBankPOS        # 앱만 멈춘다(PostgreSQL은 켜 둔다)
  (Get-Service FoodBankPOS).WaitForStatus("Stopped", "00:00:30")
  & $pos backup                   # 지금 DB도 받아 둔다(되살리기가 틀렸을 때 돌아갈 곳)
  if ($LASTEXITCODE -ne 0) { throw "지금 DB를 백업하지 못해 멈췄어요. DB는 그대로예요." }
  & $pos decrypt-backup $backup $dump
  if ($LASTEXITCODE -ne 0) { throw "백업 파일을 풀지 못해 멈췄어요. DB는 그대로예요." }
  & "$pg\pg_restore.exe" --list $dump > $null
  if ($LASTEXITCODE -ne 0) { throw "풀어 낸 파일을 읽을 수 없어 멈췄어요. DB는 그대로예요." }
  & "$pg\psql.exe" -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 5432 -U pos -d foodbank_pos -c "DROP SCHEMA public CASCADE; DROP SCHEMA IF EXISTS pos_before_restore CASCADE; CREATE SCHEMA public;"
  if ($LASTEXITCODE -ne 0) { throw "지금 DB를 비우지 못해 멈췄어요." }
  & "$pg\pg_restore.exe" --single-transaction --exit-on-error --no-owner -h 127.0.0.1 -p 5432 -U pos -d foodbank_pos $dump
  if ($LASTEXITCODE -ne 0) { throw "되살리지 못했어요. 앱은 멈춘 채로 두고 아래 안내를 보세요." }
  & $pos after-restore            # DB 구조를 이 버전에 맞추고, 메인 PC 말고 모든 PC를 중지한다
  if ($LASTEXITCODE -ne 0) { throw "되살린 DB를 이 버전에 맞추지 못했어요. 앱은 멈춘 채로 두고 개발자에게 알려 주세요. 풀어 낸 파일($dump)은 지우지 않았어요." }
  Start-Service FoodBankPOS
  (Get-Service FoodBankPOS).WaitForStatus("Running", "00:00:30")
  Remove-Item $dump
  "되살렸어요. 책임자가 관리 → PC에서 쓰는 PC를 재연결하고, 관리 → 직원에서 그만둔 사람을 다시 지워 주세요."
}
```

**되살린 뒤에 꼭 할 일**: PC 등록, 직원, PIN은 백업한 때로 돌아갑니다. 그 뒤에 삭제한 PC와 직원도 다시 들어 있습니다. 그래서 `pos after-restore`가 메인 PC 말고 모든 PC를 중지하고 등록 링크와 열린 세션을 끝냅니다. 책임자가 PC 탭에서 재연결하고, 직원 탭에서 그만둔 사람을 다시 지워 주세요. 관리 → 알림에도 같은 안내가 나옵니다.

- 풀어 낸 `.dump`는 **암호화되지 않은 파일**입니다. 외장 디스크(권한을 걸 수 없는 exFAT일 수 있음)가 아니라 메인 PC의 내 문서에 풀고, 되살린 뒤 바로 지우세요.
- `decrypt-backup`은 백업 암호를 묻습니다(자동 백업은 `pos setup`에서 적어 둔 암호, 앱 화면에서 내보낸 백업은 그때 정한 암호).
- `psql`·`pg_restore`는 `pos` 계정 암호를 묻습니다. `pos.env`의 `DATABASE_URL`에 있습니다(`postgres://pos:<암호>@…`). 자동 백업이나 `pos backup`으로 받은 파일을 되살릴 때는, 되살리기 블록 전에 같은 창에 아래를 붙여 넣으면 두 암호를 묻지 않습니다. 끝나면 창을 닫으세요.

  ```powershell
  $e = Get-Content C:\ProgramData\FoodBankPOS\pos.env -Encoding UTF8
  $env:PGPASSWORD = ([uri](($e -match '^DATABASE_URL=') -replace '^DATABASE_URL=')[0]).UserInfo.Split(':')[1]
  $env:POS_BACKUP_PASSWORD = (($e -match '^BACKUP_PASSWORD=') -replace '^BACKUP_PASSWORD=')[0]
  ```
- `DROP SCHEMA`는 지금 DB의 표를 모두 지웁니다. 백업보다 새 버전에서 생긴 표가 남지 않게 하려는 것입니다. 그래서 바로 앞의 `pos backup`을 꼭 하세요.
- `pg_restore`는 하나라도 실패하면 전부 되돌립니다. 이때는 DB가 빈 상태이고, 블록은 앱을 다시 켜지 않고 `.dump`도 남겨 둡니다. 그 `.dump`를 지운 뒤 앞에서 받은 `pos backup` 파일로 같은 순서를 다시 하세요. 빈 DB는 백업할 수 없으니 이번에는 블록에서 `& $pos backup` 줄과 바로 다음 줄을 빼고 붙여 넣습니다. 그래도 안 되면 앱을 켜지 말고 개발자에게 알려 주세요.
- 되살리기는 됐는데 앱이 30초 안에 켜지지 않으면 `.dump`를 남기고 "되살렸어요"를 보이지 않습니다. 로그(`C:\ProgramData\FoodBankPOS\logs`)를 보고 개발자에게 알려 주세요.
- 업데이트 전 백업처럼 옛 구조의 백업도 이 순서로 됩니다. `pos after-restore`가 구조를 맞춥니다. 이것이 실패하면 앱을 켜지 않고 `.dump`도 지우지 않습니다. 까닭을 고친 뒤 `pos after-restore`, `Start-Service FoodBankPOS`를 차례로 하고, 다 되면 `.dump`를 지우세요.

## 지우기

`pos service uninstall`은 앱이 켠 Funnel을 끄고 서비스 등록만 지웁니다. 데이터(`%ProgramData%\FoodBankPOS\`)와 백업은 남습니다.

프로그램을 지우려면 설정 → 앱 → FoodBank POS → 제거. 서비스 등록과 프로그램 파일, 설치할 때 만든 바탕화면 바로가기만 지우고 데이터·설정·백업은 남깁니다. 다시 깔면 남은 데이터로 서비스만 다시 등록합니다. 그사이 버전이 올라 DB 구조가 다르면 먼저 백업 폴더에 백업(`foodbank-pos-update-….posbak`)을 받은 뒤에 맞춥니다. 외장 디스크가 빠지는 등 백업하지 못하면 구조를 바꾸지 않고 멈춥니다. 데이터까지 없애려면 지운 뒤 `C:\ProgramData\FoodBankPOS`를 직접 지우세요(백업 파일을 먼저 옮겨 두세요).

## 릴리스 만들기(개발자)

1. 바뀐 것을 두 곳에 나눠 적습니다. 둘 다 개발 용어 대신 쓰는 분의 말로 적습니다.
   - **앱의 「바뀐 점」**(`CHANGELOG.md` 맨 위의 `## <버전>`): 직원이 화면에서 볼 변화를 빠짐없이 한 줄씩 적습니다. 「모두에게」와 「책임자에게만」으로 나누고 이슈 번호는 넣지 않습니다. 업데이트한 뒤와 업데이트하기 전에 앱이 보여 줍니다.
   - **릴리스 노트**(`docs/releases/<버전>.md`): 중요한 것을 골라 무엇이 좋아지는지 적습니다. [본보기](releases/template.md)를 베껴 한 줄 요약과 묶음을 채우고, 해당하는 것이 없는 묶음은 뺍니다. 줄마다 이슈 번호를 붙이고, 책임자만 해당하면 `책임자`를 붙입니다. 업데이트와 설치 방법은 저절로 붙으니 적지 않습니다.
2. **설명서 맞추기**: 바뀐 화면을 설명서의 글과 그림에 옮기고, 그 자리에 바뀐 곳 표시(`{새 <버전>|짧은 말}`, `{바뀜 <버전>|짧은 말}`)를 붙입니다. `tools/manual/content.py`의 `VERSION`과 `DATE`를 고친 뒤 `python3 tools/manual/build.py`로 `docs/manual`을 다시 만들어 함께 커밋합니다. 화면이 하나도 바뀌지 않았어도 버전은 맞춰야 합니다. 방법은 [tools/manual/README.md](../tools/manual/README.md)에 있습니다. 원본만 고치고 다시 만들지 않으면 시험이 실패하고, 설명서의 버전이 태그와 다르면 릴리스가 실패합니다.
3. `server/package.json`의 `version`과 `packaging/windows/preview.json`의 `tag_name`을 함께 올리고 병합합니다. 두 버전이 다르거나 1번의 두 글 가운데 하나라도 없으면 시험과 릴리스가 실패합니다.
4. `git tag v<버전>` → 태그를 올리면 GitHub Actions가 확인(타입 검사·빌드·단위 테스트·앱 묶음)을 거쳐 설치 파일(`FoodBankPOS-Setup-<버전>.exe`)과 `.sha256`을 만들어 초안 릴리스에 붙입니다. 설명은 1번에서 적은 릴리스 노트입니다. `node tools/release/notes.mjs`로 미리 볼 수 있습니다.
5. 먼저 써 보려면 초안을 **Pre-release**로 공개합니다. 깔린 PC는 `releases/latest`만 보므로 알림이 뜨지 않습니다. 시험 PC는 main의 `packaging/windows/preview.json`을 보고 새 버전을 찾습니다. 시험 PC의 `C:\ProgramData\FoodBankPOS\pos.env`에 `POS_RELEASES_URL=https://raw.githubusercontent.com/Just-Simple0/FoodBank-POS/main/packaging/windows/preview.json`을 적은 뒤 `Restart-Service FoodBankPOS`를 하고 화면에서 업데이트합니다. 그 줄은 다음 버전 때도 쓸 수 있으니 시험 PC에는 두어도 됩니다. 병합하고 나서 공개하기 전에는 시험 PC에 새 버전이 보여도 받을 파일이 없어 업데이트가 시작되지 않습니다.
6. 초안을 확인하고 공개합니다. 공개하면 .exe로 설치한 PC의 책임자 화면에 하루 안에 새 버전 알림이 뜹니다.

설치 파일에 넣는 앱 묶음(zip)은 로컬에서도 만들어 확인할 수 있습니다: `npm run build` → `node tools/release/package.mjs --check`.

설치 파일은 Windows에서 [Inno Setup 6](https://jrsoftware.org/isinfo.php)을 깐 뒤 `npm run build` → `node tools/release/installer.mjs`. 함께 넣는 Node·PostgreSQL·WinSW의 버전과 sha256은 `packaging/windows/deps.json`에 있습니다. 바꿀 때는 sha256도 함께 고치세요(비우면 빌드가 받은 파일의 값을 알려 주지만 태그 릴리스는 멈춥니다). Visual C++ 런타임 설치 파일은 Microsoft가 같은 주소에서 새 버전으로 바꾸므로 빌드할 때마다 새로 받고 Microsoft 서명(인증서의 조직과 Microsoft 루트 인증서 지문)을 확인합니다. Microsoft가 루트를 바꾸면 `vcredist.roots`에 새 지문을 더하세요.
