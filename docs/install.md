# 서버 PC 설치·운영 안내

사무실 서버 PC(Windows) 한 대에 FoodBank POS를 설치하고, 매일 밤 백업과 업데이트를 하는 방법입니다. 직원 PC에는 Tailscale만 설치하고 브라우저로 접속합니다.

아래 명령은 모두 **관리자 권한 PowerShell**에서 실행합니다(시작 메뉴에서 PowerShell을 오른쪽 클릭 → 관리자 권한으로 실행).

## 준비

- 절전·최대 절전을 끄고, Windows 업데이트 재부팅은 업무 시간 밖으로 정하세요.
- 디스크 암호화(BitLocker)를 켜세요.
- 자동 백업을 받을 외장 디스크를 꽂아 두세요. 드라이브 문자가 바뀌지 않게 정해 두면 좋습니다(예: `E:`).
- [Tailscale](https://tailscale.com/download/windows)을 공식 설치 파일로 설치하고 로그인하세요.

## 1. Scoop과 pos 설치

Scoop이 없다면 [scoop.sh](https://scoop.sh)의 안내대로 설치합니다. 그다음:

```powershell
scoop install git
scoop bucket add foodbank-pos https://github.com/Just-Simple0/FoodBank-POS
scoop install -g foodbank-pos/pos
```

`pos`와 함께 Node.js(`nodejs-lts`), PostgreSQL(`postgresql`), 서비스 래퍼(`winsw`)가 설치됩니다.

- **`-g`(전체 설치)를 꼭 붙이세요.** 서비스는 SYSTEM 계정으로 돌기 때문에, 관리자만 고칠 수 있는 곳(`%ProgramData%\scoop`)에 깐 프로그램만 씁니다. `-g` 없이 깔았다면 `pos setup`과 `pos service install`이 멈추고 다시 깔라고 알려 줍니다.
- `pos setup`과 `pos service install`, `pos update`는 시작할 때 `%ProgramData%\scoop` 폴더를 관리자와 SYSTEM만 고칠 수 있게 막습니다(일반 사용자는 읽고 실행만). 그래서 이 폴더의 프로그램을 깔거나 올리는 일은 관리자 권한 PowerShell에서만 됩니다.

## 2. pos setup (처음 한 번)

```powershell
pos setup --manager 관리직계정@example.com --name 이름 --backup-dir E:\FoodBankPOS-backup
```

- `--manager`: 첫 관리직의 Tailscale 로그인 계정. 빼면 물어봅니다.
- `--backup-dir`: 자동 백업 폴더(외장 디스크 권장). **폴더를 미리 만들어 두세요.** 빼면 서버 PC 안(`%ProgramData%\FoodBankPOS\backups`)에 둡니다.
- 포트를 바꿔야 하면 `--pg-port`(PostgreSQL, 기본 5432), `--port`(앱, 기본 3000).

하는 일:

1. `%ProgramData%\FoodBankPOS\`를 만들고 관리자 권한과 SYSTEM만 읽을 수 있게 막습니다(설치하는 동안만 설치한 계정도 씁니다).
2. 이 앱 전용 PostgreSQL 데이터 폴더(`pgdata`)를 만들고, 이 PC 안(127.0.0.1)에서만 접속을 받게 합니다.
3. 앱 계정(`pos`)과 DB(`foodbank_pos`)를 만들고, 설정 파일 `pos.env`를 씁니다. DB 관리자(`postgres`) 암호는 어디에도 남기지 않습니다.
4. DB 구조를 적용하고 첫 관리직 계정을 만듭니다.
5. Scoop이 PostgreSQL을 다른 큰 버전으로 올리지 않게 막습니다(`scoop hold postgresql --global`). 큰 버전이 바뀌면 데이터 폴더를 그대로 쓸 수 없기 때문입니다.

마지막에 **자동 백업 암호**를 한 번 보여 줍니다. 1번 폴더에서 설치한 계정의 권한을 빼지 못하면 암호는 보여 주되 실패로 끝나고, `pos service install`이 등록 전에 다시 막아 봅니다(막지 못하면 등록하지 않음). 설정이 중간에 멈춰도 그 권한은 빼고 끝나며, 그것마저 안 되면 따로 알려 줍니다. 종이에 적어 서버 PC와 떨어진 곳에 보관하세요. 서버 PC가 망가지면 이 암호 없이는 백업을 풀 수 없습니다.

## 3. 서비스 등록과 Tailscale Serve

```powershell
pos service install
tailscale serve --bg 3000
```

- PostgreSQL(`FoodBankPOS-PostgreSQL`)과 앱(`FoodBankPOS`)이 Windows 서비스로 등록되고, PC를 켜면 자동으로 시작합니다. 앱은 비정상으로 끝나면 다시 시작합니다. PostgreSQL에도 같은 복구 설정을 걸어 보고, 걸지 못하면 화면에 알려 줍니다(서비스 관리자의 복구 탭에서 정할 수 있습니다).
- 두 서비스는 SYSTEM 계정으로 돌고, Scoop 전체 설치(`%ProgramData%\scoop`)의 프로그램만 씁니다. 등록하기 전에 그 폴더를 관리자와 SYSTEM만 고칠 수 있게 막고, 막지 못하면 등록하지 않습니다.
- 앱 로그: `%ProgramData%\FoodBankPOS\logs\`
- 상태 보기: `pos service status`(두 서비스 상태, 앱 응답, 마지막 자동 백업)

`tailscale serve`가 보여 주는 https 주소를 직원 기기 브라우저에서 엽니다. 첫 관리직 계정으로 접속하면 기기가 자동 등록됩니다.

## 매일 밤 백업

- 매일 02:00(한국 시간)에 DB 전체를 암호화해 백업 폴더에 `foodbank-pos-nightly-YYYYMMDD-HHmm.posbak`로 남깁니다. 같은 분에 또 받으면(수동 백업 등) 기존 파일을 덮어쓰지 않고 `-2`, `-3`을 붙입니다. 서버 PC가 그 시각에 꺼져 있었으면 켜진 뒤 한 번 따라잡습니다.
- 다 쓴 파일은 다시 풀어 확인한 뒤에만 이름을 붙입니다. 실패하면 쓰다 만 파일(`.part`)을 지웁니다. 다만 정전처럼 PC가 갑자기 꺼지면 `.part`가 남을 수 있고, 같은 이름으로 다시 백업할 때 알림이 뜹니다. 그 `.part`는 지워도 됩니다.
- 백업이 1시간 안에 끝나지 않으면(디스크가 멈춤 등) 그만두고 실패로 남깁니다.
- 실패하면(외장 디스크가 빠짐 등) 관리직 화면에 알림이 뜹니다. 백업 폴더는 앱이 만들지 않습니다. 디스크를 다시 꽂고 `pos backup`으로 바로 한 번 백업한 뒤 알림을 확인하세요.
- 앱은 백업 파일을 지우지 않습니다. 3년 지난 자동 백업 파일이 있으면 알림만 띄우니, 필요 없으면 직접 지우세요.
- 지금 바로 백업: `pos backup`
- 시각을 바꾸려면 `pos.env`의 `BACKUP_AT`(예: `03:30`)을 고치고 `Restart-Service FoodBankPOS`로 앱을 다시 시작하세요.

## 업데이트

```powershell
pos update --check     # 새 버전이 있는지만
pos update             # 업데이트
```

순서: 새 버전 확인 → 앱 서비스 멈춤 → 업데이트 전 백업(`foodbank-pos-update-….posbak`) → `scoop update pos --global` → DB 구조 변경 적용 → 앱 서비스 시작·응답 확인.

앱을 먼저 멈추는 것은 백업 뒤에 들어온 기록이 업데이트 전 백업에서 빠지지 않게 하려는 것입니다. 서비스가 아니라 `pos start`로 직접 띄운 창이 있으면(설정한 주소와 이 PC 안 주소 모두 확인) 업데이트하지 않으니 그 창을 먼저 닫으세요. 백업이 실패하면 아무것도 받지 않고 앱을 다시 켭니다. 업데이트 전에 앱이 멈춰 있었다면 멈춘 채로 둡니다.

관리자 권한 PowerShell에서 실행해야 합니다. 구조 변경이나 시작, 또는 `scoop update` 자체가 도중에 실패하면 이전 버전으로 되돌리고(`scoop reset pos@이전버전`) 서비스를 다시 켭니다. DB는 자동으로 덮어쓰지 않으니, 필요하면 아래 되살리기 방법으로 업데이트 전 백업을 되살리세요. 명령이 그 방법을 화면에 함께 보여 줍니다.

PostgreSQL은 `scoop hold`로 막혀 있어 `pos update`로 바뀌지 않습니다.

## 백업 되살리기

앱 화면에는 되살리기가 없습니다. 서버 PC의 관리자 권한 PowerShell에서:

```powershell
Stop-Service FoodBankPOS        # 앱만 멈춘다(PostgreSQL은 켜 둔다)
pos backup                      # 지금 DB도 받아 둔다(되살리기가 틀렸을 때 돌아갈 곳)
pos decrypt-backup E:\FoodBankPOS-backup\foodbank-pos-nightly-20261217-0200.posbak "$env:USERPROFILE\Documents\foodbank-restore.dump"
psql -h 127.0.0.1 -p 5432 -U pos -d foodbank_pos -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"
pg_restore --single-transaction --exit-on-error --no-owner -h 127.0.0.1 -p 5432 -U pos -d foodbank_pos "$env:USERPROFILE\Documents\foodbank-restore.dump"
Start-Service FoodBankPOS
Remove-Item "$env:USERPROFILE\Documents\foodbank-restore.dump"
```

- 풀어 낸 `.dump`는 **암호화되지 않은 파일**입니다. 외장 디스크(권한을 걸 수 없는 exFAT일 수 있음)가 아니라 서버 PC의 내 문서에 풀고, 되살린 뒤 바로 지우세요.
- `decrypt-backup`은 백업 암호를 묻습니다(자동 백업은 `pos setup`에서 적어 둔 암호, 앱 화면에서 내보낸 백업은 그때 정한 암호).
- `psql`·`pg_restore`는 `pos` 계정 암호를 묻습니다. `pos.env`의 `DATABASE_URL`에 있습니다(`postgres://pos:<암호>@…`).
- `DROP SCHEMA`는 지금 DB의 표를 모두 지웁니다. 백업보다 새 버전에서 생긴 표가 남지 않게 하려는 것입니다. 그래서 바로 앞의 `pos backup`을 꼭 하세요.
- `pg_restore`는 하나라도 실패하면 전부 되돌립니다. 이때는 DB가 빈 상태이니, 앞에서 받은 `pos backup` 파일로 같은 순서를 다시 하세요.
- 업데이트를 되돌린 뒤라면 `scoop cleanup pos`로 쓰지 않는 버전 폴더를 정리할 수 있습니다.

## 지우기

`pos service uninstall`은 서비스 등록만 지웁니다. 데이터(`%ProgramData%\FoodBankPOS\`)와 백업은 남습니다. `scoop uninstall pos`도 데이터 폴더는 건드리지 않습니다.

## 릴리스 만들기(개발자)

1. `server/package.json`의 `version`을 올리고 병합합니다.
2. `git tag v<버전>` → 태그를 올리면 GitHub Actions가 묶음(`foodbank-pos-<버전>.zip`, `.sha256`)을 만들어 초안 릴리스에 붙입니다.
3. 초안을 확인하고 공개합니다.
4. `node tools/release/update-manifest.mjs <버전> <sha256>`으로 `bucket/pos.json`을 갱신해 PR로 올립니다. 이것이 병합돼야 `pos update`가 새 버전을 받습니다.

묶음은 로컬에서도 만들 수 있습니다: `npm run build` → `node tools/release/package.mjs --check`.
