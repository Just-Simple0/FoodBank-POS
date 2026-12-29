# 메인 PC 설치·운영 안내

사무실 메인 PC(Windows) 한 대에 FoodBank POS를 설치하고, 매일 밤 백업과 업데이트를 하는 방법입니다. 메인 PC는 서버를 겸하면서 여러 직원이 업무를 보는 PC입니다. 다른 사무실 PC에는 Tailscale만 설치하고 브라우저로 접속합니다. 사무실 PC는 메인 PC까지 모두 **사무실 공용 계정** 하나로 Tailscale에 로그인하고, 앱에서 직원을 고르고 PIN을 넣어 씁니다.

컴퓨터에 익숙하지 않은 분은 인쇄해서 옆에 두고 따라 할 수 있는 쉬운 설명서를 보세요: [메인 PC 준비하기](guide/메인PC.md), [사무실 PC 준비하기](guide/직원PC.md). 이 문서는 운영자·개발자용으로 자세히 적은 것입니다.

설치는 GitHub Releases의 **설치 파일(.exe)** 로 합니다. 마법사가 처음 설정과 서비스 등록까지 하고, 업데이트도 책임자 화면에서 누르면 됩니다. 예전 버전에서 Scoop으로 깔았거나 `tailscale serve`를 쓰던 PC는 아래 "예전 설정에서 옮기기"를 먼저 보세요.

개발자가 메인 PC가 아닌 시험 PC에 깔아 합성 데이터로 화면을 확인하는 순서는 [시험 PC에 깔아 보기](try-on-windows.md)에 있습니다. 거기서 쓰는 시험 설치(`/TESTINSTALL=1`, `pos setup --test-install`)는 실제 메인 PC에서 쓰지 마세요.

아래 명령은 모두 **관리자 권한 PowerShell**에서 실행합니다(시작 메뉴에서 PowerShell을 오른쪽 클릭 → 관리자 권한으로 실행).

## 준비

아래에서 절전 끄기와 Tailscale 준비는 설치 마법사 화면에서 함께 합니다(아래 "설치 파일(.exe)로 설치"). 직접 해 두었으면 건너뜁니다.

- 절전·최대 절전을 끄고, Windows 업데이트 재부팅은 업무 시간 밖으로 정하세요.
- 디스크 암호화(BitLocker)를 켜세요.
- 자동 백업을 받을 외장 디스크를 꽂아 두세요. 드라이브 문자가 바뀌지 않게 정해 두면 좋습니다(예: `E:`).
- [Tailscale](https://tailscale.com/download/windows)을 공식 설치 파일로 설치하고, **사무실 공용 계정**으로 로그인하세요. 책임자 본인 계정으로 로그인하면 직원 고르기가 나오지 않고, 메인 PC를 쓰는 모든 사람이 책임자가 됩니다(아래 "사무실 PC를 여러 직원이 쓸 때").
- 그 계정의 [Tailscale 관리 콘솔](https://login.tailscale.com/admin/dns) → DNS에서 **MagicDNS**와 **HTTPS 인증서**를 켜세요. 앱이 이 이름으로 HTTPS 인증서를 받습니다.
- **Run unattended를 켜세요.** Windows의 Tailscale은 기본으로 로그인한 Windows 사용자 안에서 돌아, 그 사람이 로그아웃하거나 PC가 다시 시작되면 끊깁니다. Tailscale 아이콘 → Preferences → **Run unattended**, 또는 `tailscale set --unattended=true`. 켠 Windows 계정이 이 PC의 Tailscale 설정을 갖게 되어 다른 계정에서는 바꿀 수 없으니 관리자 계정에서 켜세요([Tailscale 문서](https://tailscale.com/docs/how-to/run-unattended)).
- **노드 키 만료를 끄세요.** 기기 로그인(노드 키)은 기본 **180일** 뒤 만료되고, 그러면 모든 직원이 접속하지 못합니다. 관리 콘솔 → [Machines](https://login.tailscale.com/admin/machines) → 메인 PC 줄의 ⋯ → **Disable key expiry**. 믿는 기기에만 쓰는 설정이라 메인 PC와 사무실 PC에서만 끕니다(사무실 PC는 준비 파일이 안내합니다). 본인 계정으로 쓰는 노트북은 그대로 두고, 만료되면 본인이 다시 로그인합니다.

### 남은 준비만 다시 하기(pos prepare)

설치 마법사에서 건너뛰었거나 마지막 화면에 "남은 일"이 나왔으면, 관리자 권한 PowerShell에서 `pos prepare`를 실행합니다. 마법사와 같은 것을 PowerShell 창에서 차례로 확인하고, 이미 된 것은 건너뜁니다. 절전 끄기와 Tailscale 설치는 `y`를 눌렀을 때만 하고, 로그인 화면은 Enter를 누르면 엽니다. 로그인되면 Run unattended는 더 묻지 않고 켭니다.

1. 절전·최대 절전(전원에 꽂혀 있을 때) 끄기
2. Tailscale이 없으면 설치: winget의 `Tailscale.Tailscale`, 안 되면 pkgs.tailscale.com의 공식 MSI를 받아 Tailscale Inc. 서명을 확인한 뒤 설치합니다. 서명이 다르면 설치하지 않습니다.
3. 로그인 화면을 열고 기다린 뒤 Run unattended 켜기
4. MagicDNS와 HTTPS 인증서: 인증서를 한 번 받아 보고, 안 되면 관리 콘솔의 DNS 페이지를 열고 기다립니다.
5. 노드 키 만료: 켜져 있으면 관리 콘솔의 Machines 페이지를 열고 기다립니다.

끝내지 못한 것이 있어도 설치는 이어지고, 남은 일을 화면에 보여 줍니다. 조용한 설치(`/VERYSILENT`), 업데이트, 입력을 받을 수 없는 창에서는 아무것도 묻거나 바꾸지 않습니다.

## 설치 파일(.exe)로 설치

1. [Releases](https://github.com/Just-Simple0/FoodBank-POS/releases/latest)에서 `FoodBankPOS-Setup-<버전>.exe`를 받습니다. 같은 이름의 `.sha256`과 맞춰 보려면 PowerShell에서 `Get-FileHash .\FoodBankPOS-Setup-<버전>.exe`.
2. 실행합니다. 코드 서명이 없어 "Windows의 PC 보호" 창이 뜨면 **추가 정보 → 실행**을 누르세요. 관리자 권한을 묻습니다.
3. **첫 책임자**: 책임자 본인의 Tailscale 로그인 계정(예: `manager@example.com`), 이름, PIN(숫자 6자리)을 적습니다. 사무실 PC에서 이 사람을 고를 때 그 PIN을 씁니다.
4. **매일 밤 백업**: 백업 폴더(외장 디스크 권장)를 고르고 설치합니다.
5. **이 PC 준비**: 절전 끄기와 Tailscale 설치. 켜 둔 칸만 하고, 이미 된 것은 흐리게 보입니다.
6. **사무실 공용 계정으로 로그인**: 로그인 페이지를 열고 로그인될 때까지 기다린 뒤 Run unattended를 켭니다. 첫 책임자와 같은 계정이면 알리고, 그 자리에서 다른 계정으로 바꿀 수 있습니다. 나중에 해도 됩니다.
7. **주소와 로그인 만료**: 관리 콘솔에서 MagicDNS, HTTPS 인증서, 노드 키 만료를 바꾸면 화면이 저절로 "됨"으로 바뀝니다. 다 켜지면 인증서를 한 번 받아 봅니다.
8. **마무리**: 처음 설정과 서비스 등록(아래 "처음 설정(pos setup)"과 "서비스와 접속 주소"의 일), 이 PC의 Tailscale 계정을 공용 계정(담당자)으로 등록, 바탕화면 파일 만들기, 앱 주소가 답하는지 확인까지 합니다. 누를 것은 없습니다.
9. **자동 백업 암호**: 종이에 적어 메인 PC와 떨어진 곳에 두세요. 이 화면은 다시 나오지 않습니다. 암호는 이 화면과 설정 파일(`pos.env`, 관리자만 읽음)에만 있습니다.
10. 마지막 화면에서 **마침**을 누르면 앱이 브라우저에 열립니다. "남은 일"이 있으면 `pos prepare`로 이어서 합니다.

- 프로그램은 `C:\Program Files\FoodBankPOS`, 설정·데이터·백업·로그는 `C:\ProgramData\FoodBankPOS`에 있습니다. `pos` 명령도 PATH에 올라가 관리자 권한 PowerShell에서 그대로 쓸 수 있습니다(설치 직후 새로 연 창에서).
- Node.js·PostgreSQL 16·WinSW가 함께 들어 있어 따로 깔 것이 없습니다. PostgreSQL에 필요한 Visual C++ 런타임은 PC에 없거나 오래됐을 때만 설치 중에 함께 깝니다. 깔지 못하면 프로그램 파일을 바꾸지 않고 멈추고, Windows를 다시 시작해야 하면 다시 시작한 뒤 설치 파일을 다시 실행하라고 알립니다. 함께 넣은 프로그램과 라이선스는 설치 폴더의 `THIRD-PARTY.txt`에 있습니다.
- "마무리"가 실패하면 까닭과 다시 할 명령이 화면에 나옵니다. 고친 뒤 **다시 하기**를 누르거나, 관리자 권한 PowerShell에서 그 명령을 실행합니다. 설정은 끝나고 서비스 등록만 안 됐다면 `pos service install`, 그 밖에는 `pos setup --service`입니다. 기록은 `C:\ProgramData\FoodBankPOS\logs`의 `installer-<시각>.log`에 있습니다(암호와 PIN은 가려집니다).
- "마무리" 전에는 **그만두기**로 멈출 수 있습니다. 프로그램 파일만 깔린 채 끝나고, 설치 파일을 다시 실행하면 처음부터 이어집니다.
- 조용히 실행(`/VERYSILENT`)하면 파일만 깔고 처음 설정은 하지 않습니다.
- 이미 설치된 PC에서 설치 파일을 다시 실행하면 거절합니다. 업데이트는 아래 "업데이트"를 보세요.

## 처음 설정(pos setup)

설치 마법사의 "마무리"가 대신 합니다. 마법사 없이 조용히 깔았거나(`/VERYSILENT`) 처음 설정이 도중에 멈췄을 때 직접 실행합니다.

```powershell
pos setup --manager 책임자계정@example.com --name 이름 --backup-dir E:\FoodBankPOS-backup
```

- `--manager`: 첫 책임자의 Tailscale 로그인 계정. 빼면 물어봅니다.
- `--backup-dir`: 자동 백업 폴더(외장 디스크 권장). **폴더를 미리 만들어 두세요.** 빼면 메인 PC 안(`%ProgramData%\FoodBankPOS\backups`)에 둡니다.
- 포트를 바꿔야 하면 `--pg-port`(PostgreSQL, 기본 5432), `--port`(앱, 기본 3000).

하는 일:

1. `%ProgramData%\FoodBankPOS\`를 만들고 관리자 권한과 SYSTEM만 읽을 수 있게 막습니다(설치하는 동안만 설치한 계정도 씁니다).
2. 이 앱 전용 PostgreSQL 데이터 폴더(`pgdata`)를 만들고, 이 PC 안(127.0.0.1)에서만 접속을 받게 합니다.
3. 앱 계정(`pos`)과 DB(`foodbank_pos`)를 만들고, 설정 파일 `pos.env`를 씁니다. DB 관리자(`postgres`) 암호는 어디에도 남기지 않습니다.
4. DB 구조를 적용하고 첫 책임자 계정을 만듭니다.

마지막에 **자동 백업 암호**를 한 번 보여 줍니다. 1번 폴더에서 설치한 계정의 권한을 빼지 못하면 암호는 보여 주되 실패로 끝나고, `pos service install`이 등록 전에 다시 막아 봅니다(막지 못하면 등록하지 않음). 설정이 중간에 멈춰도 그 권한은 빼고 끝나며, 그것마저 안 되면 따로 알려 줍니다. 종이에 적어 메인 PC와 떨어진 곳에 보관하세요. 메인 PC가 망가지면 이 암호 없이는 백업을 풀 수 없습니다.

## 서비스와 접속 주소

설치 마법사가 이어서 합니다. 직접 할 때는:

```powershell
pos service install
```

- PostgreSQL(`FoodBankPOS-PostgreSQL`)과 앱(`FoodBankPOS`)이 Windows 서비스로 등록되고, PC를 켜면 자동으로 시작합니다. 앱은 비정상으로 끝나면 다시 시작합니다. PostgreSQL에도 같은 복구 설정을 걸어 보고, 걸지 못하면 화면에 알려 줍니다(서비스 관리자의 복구 탭에서 정할 수 있습니다).
- 두 서비스는 SYSTEM 계정으로 돌고, 설치 폴더(`C:\Program Files\FoodBankPOS`)의 프로그램만 씁니다. 등록하기 전에 그 폴더를 관리자와 SYSTEM만 고칠 수 있게 막고, 막지 못하면 등록하지 않습니다.
- 앱 로그: `%ProgramData%\FoodBankPOS\logs\`
- 상태 보기: `pos service status`(두 서비스 상태, 앱 응답, 마지막 자동 백업)

앱이 메인 PC의 Tailscale 주소에 HTTPS를 직접 엽니다(`tailscale serve`는 쓰지 않습니다). 주소는 `https://<메인 PC 이름>.<tailnet 이름>.ts.net/`이고, 로그(`FoodBankPOS` 서비스 로그)에 `주소:`로 나옵니다. 메인 PC의 브라우저도 이 주소로 엽니다. `127.0.0.1`로 열면 막힙니다.

- 주소가 열리지 않으면 로그에서 "HTTPS를 아직 열지 못했어요" 줄을 보세요. Tailscale이 꺼져 있거나, 관리 콘솔에서 MagicDNS·HTTPS 인증서가 꺼져 있거나, 다른 프로그램이 443 포트를 쓰는 경우입니다. 앱은 15초마다 다시 해 보니 고친 뒤 기다리면 열립니다.
- `pos service install`은 Windows 방화벽에 `FoodBankPOS-HTTPS` 규칙을 만들어, 그 포트의 들어오는 연결을 Tailscale 주소(`100.64.0.0/10`)에서만 받습니다. 사무실 LAN이나 인터넷 쪽은 열지 않습니다. 메인 PC에서는 열리는데 다른 사무실 PC에서만 안 열리면 이 규칙이 있는지 보세요. `pos service uninstall`이 규칙도 지웁니다.
- 443을 다른 프로그램이 꼭 써야 하면 `pos.env`의 `HTTPS_PORT`를 바꾸고(예: `8443`) `pos service install`(방화벽 규칙을 새 포트로 바꿉니다)과 `Restart-Service FoodBankPOS`를 차례로 실행합니다. 주소 끝에 `:8443`이 붙습니다.

메인 PC의 브라우저에서 "tailnet에서 이 기기를 찾지 못했어요"가 뜨면 메인 PC가 자기 주소로 들어온 요청을 못 알아본 것이니 개발자에게 알려 주세요.

설치 마법사는 이 PC의 Tailscale 계정을 앱의 **공용 계정**(담당자)으로 등록하고 첫 책임자의 PIN도 정합니다. 그래서 메인 PC에서 이 주소를 열면 바로 직원 고르기가 나오고, 첫 책임자를 골라 그 PIN으로 들어갑니다. 직원 고르기 대신 승인 대기가 나오거나 고르지 않고 책임자로 들어가면 관리자 권한 PowerShell에서 `pos prepare`를 하세요.

## 다른 사무실 PC 준비

다른 사무실 PC에는 이 앱을 깔지 않습니다. 메인 PC가 만든 준비 파일을 그 PC에서 더블클릭하면 Tailscale 설치·사무실 공용 계정 로그인·로그인 만료 끄기·연결 확인·바탕화면 바로가기까지 차례로 합니다([사무실 PC 준비하기](guide/직원PC.md)).

```powershell
pos staff-kit                 # 메인 PC의 공용 바탕화면에 직원PC-준비.cmd
pos staff-kit E:\             # USB에 바로
```

- 설치 마법사도 만들어 둡니다. 메인 PC 이름이나 `HTTPS_PORT`, 메인 PC의 Tailscale 계정을 바꿨으면 다시 만들어 나눠 주세요.
- 파일에는 메인 PC 주소만 들어 있고 비밀값·계정·직원 이름은 없습니다. 메일은 `.cmd` 첨부를 막는 곳이 많으니 USB로 옮기세요.
- 처음 한 번은 사무실 계정 암호를 아는 분이 그 PC에서 직접 로그인합니다. 그 브라우저에 사무실 계정(메일, Tailscale 관리 콘솔)이 로그인된 채 남으니 **끝나면 로그아웃하세요**. 로그아웃해도 Tailscale 연결은 그대로입니다.
- 다른 계정으로 로그인돼 있어 메인 PC가 안 보이면 지금 계정을 보여 주고 바꿀지 묻습니다. `tailscale login`으로 사무실 계정을 더하는 것이라 예전 계정은 지워지지 않고, 시계 옆 Tailscale 아이콘에서 다시 고를 수 있습니다.
- 로그인 만료는 관리 콘솔 → Machines에서 그 PC 줄의 ⋯ → **Disable key expiry**로 끕니다. 나중으로 미뤄도 준비는 끝까지 가고, 준비 파일을 다시 열면 이어서 합니다.
- 관리자 권한은 Tailscale 설치에만 씁니다. 직원이 표준 계정이어도 로그인과 바로가기는 직원 계정에 남습니다. 이미 된 단계는 건너뛰므로 여러 번 실행해도 됩니다.
- PC를 버리거나 사무실 밖으로 내보낼 때는 관리 콘솔 → Machines에서 그 PC를 지우세요(⋯ → **Remove**). 만료를 꺼 두어 저절로 풀리지 않습니다.

## 예전 설정에서 옮기기

새 버전은 한 가지 방식만 씁니다: `.exe` 설치 파일로 깔고, 앱이 메인 PC의 Tailscale 주소에 HTTPS를 직접 엽니다. 그 전에 깐 시험 PC에는 아래 중 하나가 남아 있을 수 있습니다. 모두 관리자 권한 PowerShell에서 하고, 설정 파일은 `C:\ProgramData\FoodBankPOS\pos.env`입니다(관리자 권한 메모장으로 엽니다). 고치기 전 줄은 지우기 전에 다른 곳에 적어 두세요.

### serve 설정이 남아 있을 때(`IDENTITY_MODE=serve`)

앱이 시작하지 않고 로그(`C:\ProgramData\FoodBankPOS\logs`)와 `pos` 명령에 "예전 serve 방식 설정(IDENTITY_MODE=serve)이 남아 있어요"가 나옵니다. `pos service install`도 같은 안내를 보이고 등록하지 않습니다.

1. Tailscale 관리 콘솔 → DNS에서 MagicDNS와 HTTPS 인증서가 켜져 있는지 봅니다.
2. `pos.env`에서 `IDENTITY_MODE=serve` 줄을 지우고 저장합니다(`HOST`는 `127.0.0.1` 그대로, HTTPS 포트는 따로 적지 않으면 443).
3. `tailscale serve status`로 지금 켜 둔 Serve를 보고, POS가 쓰던 경로(`https://…ts.net/` → `http://127.0.0.1:3000`) 하나만 `tailscale serve --https=443 --set-path=/ off`로 끕니다. `tailscale serve reset`이나 `--set-path` 없는 `off`는 다른 서비스까지 끊으니 쓰지 마세요. 끈 뒤 `tailscale serve status`에 443을 쓰는 다른 경로가 남아 있으면 앱이 443을 열 수 없으니, 2에서 `pos.env`에 `HTTPS_PORT=8443`처럼 다른 포트를 적습니다(주소 끝에 `:8443`이 붙습니다).
4. `pos service install` — 방화벽 규칙(`FoodBankPOS-HTTPS`)을 만들고 서비스 설정을 새로 씁니다.
5. `Restart-Service FoodBankPOS`
6. 로그에 `주소:` 줄이 나오면 메인 PC와 **다른 사무실 PC** 한 대 이상에서 그 주소(`https://<메인 PC 이름>.<tailnet 이름>.ts.net/`)가 열리는지 확인합니다. 메인 PC에서만 열리는 것으로는 부족합니다(메인 PC 자신은 방화벽을 거치지 않습니다).
7. 메인 PC나 다른 사무실 PC의 Tailscale이 본인 계정으로 로그인돼 있었다면 사무실 공용 계정으로 바꿉니다(아래 "사무실 PC를 여러 직원이 쓸 때").

### HOST에 Tailscale 주소를 적은 예전 direct 설정일 때

`pos.env`에 `HOST=<메인 PC의 tailnet IP>`가 있으면 앱이 시작하지 않고 "HOST는 127.0.0.1로 두세요"가 나옵니다. 예전처럼 `http://<tailnet IP>:<PORT>/`로 여는 방식은 없어졌습니다.

1. 관리 콘솔 → DNS에서 MagicDNS와 HTTPS 인증서가 켜져 있는지 봅니다.
2. `pos.env`의 `HOST`를 `127.0.0.1`로 바꿉니다. `IDENTITY_MODE=direct` 줄은 그대로 둬도 되고 지워도 됩니다.
3. `pos service install`(방화벽 규칙을 만듭니다)과 `Restart-Service FoodBankPOS`를 차례로 실행합니다.
4. 위 6처럼 다른 사무실 PC에서 새 주소가 열리는지 확인합니다.
5. 열리는 것을 확인한 뒤, 예전 방식으로 열던 방화벽 규칙(`PORT` 번호를 직접 연 규칙)을 지웁니다. 지우기 전에 그 규칙의 이름, 포트, 원격 주소 범위를 적어 둡니다.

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
6. `tailscale serve`를 켜 두었다면 깔기 전에 위 "serve 설정이 남아 있을 때"의 3처럼 POS가 쓰던 경로만 끕니다. 그다음 위 "설치 파일(.exe)로 설치"대로 새로 깝니다. `tailscale serve status`에 443을 쓰는 다른 경로가 남아 있었다면, 새 설치가 만든 `C:\ProgramData\FoodBankPOS\pos.env`에 `HTTPS_PORT=8443`을 적고 `pos service install`(방화벽 규칙을 새 포트로) → `Restart-Service FoodBankPOS`를 한 뒤, 다른 사무실 PC에서 `https://<메인 PC 이름>.<tailnet 이름>.ts.net:8443/`이 열리는지 확인합니다(5에서 옮긴 예전 설정 파일에 적은 포트는 새 설치에 넘어가지 않습니다).
7. 2에서 받은 백업을 되살리려면 아래 "백업 되살리기"를 따라 합니다(`decrypt-backup`은 2에서 적어 둔 암호를 묻습니다). Scoop 도구는 지웠으니 설치 파일이 둔 도구를 씁니다(그 절의 `$pg`).
8. 되살린 데이터가 화면에 보이는지 확인한 뒤에 5에서 옮긴 예전 폴더를 지웁니다.

## 사무실 PC를 여러 직원이 쓸 때

메인 PC는 서버이면서 여러 직원이 가장 많이 쓰는 업무 PC이고, 다른 사무실 PC도 여러 직원이 돌아가며 씁니다. 그래서:

- **Windows 계정**: 메인 PC에서 직원은 표준 계정(관리자 아님)으로 씁니다. 관리자 계정과 암호는 운영자만 압니다. 설정 파일(DB 암호, 백업 암호)·데이터·백업 폴더는 관리자와 SYSTEM만 읽을 수 있어, 표준 계정으로는 열리지 않습니다.
- **Tailscale 계정**: 사무실 PC는 메인 PC까지 모두 사무실 공용 계정으로 로그인해 둡니다. 이 계정은 Tailscale 관리 콘솔도 열 수 있으니 암호는 책임자만 알고, 로그인은 책임자가 직접 해 줍니다.
- **공용 계정**: 설치 마법사가 메인 PC의 계정을 앱의 공용 계정으로 등록합니다. 이 계정으로 들어온 기기에서는 직원을 고르고 PIN을 넣어야 쓸 수 있고, 한 일은 고른 직원 이름으로 남습니다. 공용 계정은 기기 수 제한이 없어, 사무실 PC를 더할 때 따로 승인할 것이 없습니다.
- **공용 계정을 직접 정할 때**: 예전 버전에서 올렸거나 마법사에서 로그인을 건너뛰었다면 관리자 권한 PowerShell에서 `pos prepare`를 합니다. 책임자가 이미 들어갈 수 있으면 관리 → 사용자 관리에서 사무실 계정을 **담당자**로 승인하고, 그 계정을 열어 **공용 계정으로 정하기**를 눌러도 됩니다.
- **직원 추가**: 관리 → 사용자 관리 → **사무실 PC 전용 직원 추가**에서 이름·역할·임시 PIN만으로 만듭니다. 이 직원은 사무실 PC에서만 들어올 수 있고, Tailscale 계정은 필요 없습니다.
- **PIN 나눠 주기**: 임시 PIN(숫자 6자리, '무작위로'도 됨)을 직원에게 직접 알려 줍니다. 직원은 처음 들어올 때 자기 PIN으로 바꿉니다. 잊었으면 직원 줄의 **임시 PIN**(또는 직원을 열고 **임시 PIN 주기**)으로 새로 줍니다. **PIN은 나눠 쓰지 않습니다.** 사무실 PC에서 누가 한 일인지 가리는 것은 PIN뿐입니다.
- **잠금**: 다 쓰면 화면의 **잠금**을 누릅니다. 손대지 않으면 담당자는 10분, 책임자는 5분 뒤 저절로 잠깁니다. PIN을 5번 틀리면 그 직원은 잠기고 책임자에게 알림이 가니, 본인이 맞으면 **잠금 풀기**나 새 임시 PIN을 줍니다.

### 본인 계정으로 자기 기기에서 쓰기(선택)

책임자 노트북처럼 한 사람만 쓰는 기기는 본인 Tailscale 계정으로 써도 됩니다. 그때만 메인 PC를 공유합니다.

1. 관리 콘솔 → Machines → 메인 PC → ⋯ → **Share**에서 그 사람의 계정에 초대를 보냅니다. 공유받은 사람은 메인 PC 하나에만 닿습니다. 초대는 받는 사람이 직접 수락해야 하고, 쓰지 않으면 30일 뒤 만료됩니다.
2. 그 기기에 Tailscale을 깔고 본인 계정으로 로그인해 초대를 수락한 뒤 주소를 엽니다. 준비 파일을 열면 바로가기까지 만들어 줍니다(메인 PC가 보이면 계정은 바꾸지 않습니다).
3. 첫 책임자 계정은 바로 들어가고, 다른 계정은 책임자가 사용자 관리에서 승인합니다. 본인 계정은 기기 수 제한이 있습니다.
4. 이 사람이 사무실 PC도 쓰면 **사무실 PC 전용 직원**으로 따로 만들지 말고, 승인한 계정에 **임시 PIN**을 주세요. 따로 만들면 같은 사람이 두 이름으로 남습니다.

## 매일 밤 백업

- 매일 02:00(한국 시간)에 DB 전체를 암호화해 백업 폴더에 `foodbank-pos-nightly-YYYYMMDD-HHmm.posbak`로 남깁니다. 같은 분에 또 받으면(수동 백업 등) 기존 파일을 덮어쓰지 않고 `-2`, `-3`을 붙입니다. 메인 PC가 그 시각에 꺼져 있었으면 켜진 뒤 한 번 따라잡습니다.
- 다 쓴 파일은 다시 풀어 확인한 뒤에만 이름을 붙입니다. 실패하면 쓰다 만 파일(`.part`)을 지웁니다. 다만 정전처럼 PC가 갑자기 꺼지면 `.part`가 남을 수 있고, 같은 이름으로 다시 백업할 때 알림이 뜹니다. 그 `.part`는 지워도 됩니다.
- 백업이 1시간 안에 끝나지 않으면(디스크가 멈춤 등) 그만두고 실패로 남깁니다.
- 실패하면(외장 디스크가 빠짐 등) 책임자 화면에 알림이 뜹니다. 백업 폴더는 앱이 만들지 않습니다. 디스크를 다시 꽂고 `pos backup`으로 바로 한 번 백업한 뒤 알림을 확인하세요.
- 앱은 백업 파일을 지우지 않습니다. 3년 지난 자동 백업 파일이 있으면 알림만 띄우니, 필요 없으면 직접 지우세요.
- 지금 바로 백업: `pos backup`
- 시각을 바꾸려면 `pos.env`의 `BACKUP_AT`(예: `03:30`)을 고치고 `Restart-Service FoodBankPOS`로 앱을 다시 시작하세요.

## 업데이트

서버가 하루 한 번 새 버전을 확인해 책임자 화면에 **새 버전** 알림을 띄웁니다. 자동으로 바꾸지는 않습니다.

1. 손님 응대가 없을 때 관리 → 알림 맨 위의 **프로그램 버전**에서 **<버전>으로 업데이트**를 누르고 한 번 더 확인합니다.
2. 몇 분 동안 모든 PC에서 앱이 멈췄다가 다시 켜집니다. 화면에 결과가 나옵니다.

메인 PC에서 바로 해도 됩니다(관리자 권한 PowerShell):

```powershell
pos update --check     # 새 버전이 있는지만
pos update             # 업데이트
```

순서: 지금 버전과 새 버전의 설치 파일을 먼저 받아(`.sha256`으로 확인) → 앱 서비스 멈춤 → 업데이트 전 백업(`foodbank-pos-update-….posbak`) → PostgreSQL 멈춤 → 새 설치 파일을 조용히 실행 → PostgreSQL 시작 → DB 구조 변경 적용 → 앱 서비스 시작·응답 확인. 도중에 실패하면 받아 둔 지금 버전의 설치 파일로 되돌리고 책임자 알림 **업데이트 실패**를 남깁니다. 화면에서 띄운 업데이트의 기록은 `C:\ProgramData\FoodBankPOS\logs\update-<시각>.log`에 있습니다.

- 앱을 먼저 멈추는 것은 백업 뒤에 들어온 기록이 업데이트 전 백업에서 빠지지 않게 하려는 것입니다. 서비스가 아니라 `pos start`로 직접 띄운 창이 있으면(설정한 주소와 이 PC 안 주소 모두 확인) 업데이트하지 않으니 그 창을 먼저 닫으세요. 백업이 실패하면 설치 파일을 실행하지 않고 앱을 다시 켭니다. 업데이트 전에 앱이 멈춰 있었다면 멈춘 채로 둡니다.
- DB는 자동으로 덮어쓰지 않으니, 되돌린 뒤 필요하면 아래 되살리기 방법으로 업데이트 전 백업을 되살리세요. 명령이 그 방법을 화면에 함께 보여 줍니다.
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
  & "$pg\psql.exe" -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 5432 -U pos -d foodbank_pos -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"
  if ($LASTEXITCODE -ne 0) { throw "지금 DB를 비우지 못해 멈췄어요." }
  & "$pg\pg_restore.exe" --single-transaction --exit-on-error --no-owner -h 127.0.0.1 -p 5432 -U pos -d foodbank_pos $dump
  if ($LASTEXITCODE -ne 0) { throw "되살리지 못했어요. 앱은 멈춘 채로 두고 아래 안내를 보세요." }
  Start-Service FoodBankPOS
  (Get-Service FoodBankPOS).WaitForStatus("Running", "00:00:30")
  Remove-Item $dump
  "되살렸어요."
}
```

- 풀어 낸 `.dump`는 **암호화되지 않은 파일**입니다. 외장 디스크(권한을 걸 수 없는 exFAT일 수 있음)가 아니라 메인 PC의 내 문서에 풀고, 되살린 뒤 바로 지우세요.
- `decrypt-backup`은 백업 암호를 묻습니다(자동 백업은 `pos setup`에서 적어 둔 암호, 앱 화면에서 내보낸 백업은 그때 정한 암호).
- `psql`·`pg_restore`는 `pos` 계정 암호를 묻습니다. `pos.env`의 `DATABASE_URL`에 있습니다(`postgres://pos:<암호>@…`).
- `DROP SCHEMA`는 지금 DB의 표를 모두 지웁니다. 백업보다 새 버전에서 생긴 표가 남지 않게 하려는 것입니다. 그래서 바로 앞의 `pos backup`을 꼭 하세요.
- `pg_restore`는 하나라도 실패하면 전부 되돌립니다. 이때는 DB가 빈 상태이고, 블록은 앱을 다시 켜지 않고 `.dump`도 남겨 둡니다. 그 `.dump`를 지운 뒤 앞에서 받은 `pos backup` 파일로 같은 순서를 다시 하세요. 그래도 안 되면 앱을 켜지 말고 개발자에게 알려 주세요.
- 되살리기는 됐는데 앱이 30초 안에 켜지지 않으면 `.dump`를 남기고 "되살렸어요"를 보이지 않습니다. 로그(`C:\ProgramData\FoodBankPOS\logs`)를 보고 개발자에게 알려 주세요.

## 지우기

`pos service uninstall`은 서비스 등록만 지웁니다. 데이터(`%ProgramData%\FoodBankPOS\`)와 백업은 남습니다.

프로그램을 지우려면 설정 → 앱 → FoodBank POS → 제거. 서비스 등록과 프로그램 파일만 지우고 데이터·설정·백업은 남깁니다. 다시 깔면 남은 데이터로 서비스만 다시 등록합니다. 데이터까지 없애려면 지운 뒤 `C:\ProgramData\FoodBankPOS`를 직접 지우세요(백업 파일을 먼저 옮겨 두세요).

## 릴리스 만들기(개발자)

1. `server/package.json`의 `version`을 올리고 병합합니다.
2. `git tag v<버전>` → 태그를 올리면 GitHub Actions가 확인(타입 검사·빌드·단위 테스트·앱 묶음)을 거쳐 설치 파일(`FoodBankPOS-Setup-<버전>.exe`)과 `.sha256`을 만들어 초안 릴리스에 붙입니다.
3. 초안을 확인하고 공개합니다. 공개하면 .exe로 설치한 PC의 책임자 화면에 하루 안에 새 버전 알림이 뜹니다.

설치 파일에 넣는 앱 묶음(zip)은 로컬에서도 만들어 확인할 수 있습니다: `npm run build` → `node tools/release/package.mjs --check`.

설치 파일은 Windows에서 [Inno Setup 6](https://jrsoftware.org/isinfo.php)을 깐 뒤 `npm run build` → `node tools/release/installer.mjs`. 함께 넣는 Node·PostgreSQL·WinSW의 버전과 sha256은 `packaging/windows/deps.json`에 있습니다. 바꿀 때는 sha256도 함께 고치세요(비우면 빌드가 받은 파일의 값을 알려 주지만 태그 릴리스는 멈춥니다). Visual C++ 런타임 설치 파일은 Microsoft가 같은 주소에서 새 버전으로 바꾸므로 빌드할 때마다 새로 받고 Microsoft 서명(인증서의 조직과 Microsoft 루트 인증서 지문)을 확인합니다. Microsoft가 루트를 바꾸면 `vcredist.roots`에 새 지문을 더하세요.
