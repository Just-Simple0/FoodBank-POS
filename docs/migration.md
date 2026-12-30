# 예전 앱 데이터 옮기기 (개발자용)

예전 앱(Firebase)의 데이터를 메인 PC의 FoodBank POS로 옮기는 방법을 자세히 적은 것입니다. **그날 현장에서는 [옮기는 날 순서표](move-day.md)를 위에서 아래로 따라 하세요.** 순서표의 명령은 자동 검사가 진짜 Windows에서 가짜 자료로 그대로 돌려 봅니다. 실제 고객 정보를 다루므로 개발자가 직접, 아래 순서대로만 합니다.

- 데이터는 예전 앱에서 **읽기만** 합니다. 내보내기 도구는 Firestore에 아무것도 쓰거나 지우지 않습니다.
- 내보낸 파일은 메인 PC 안에만 둡니다. 메일·메신저·클라우드 드라이브·이 저장소에 올리지 않습니다.
- 옮기기는 **비어 있는 DB**(막 `pos setup`을 끝낸 DB)에만 됩니다. 고객·상품·분류 정책·제공·방문·승인 요청이 하나라도 있으면 멈춥니다. 직원과 등록한 PC는 있어도 됩니다.
- 도중에 하나라도 실패하면 전부 되돌립니다(한 번의 트랜잭션). 고친 뒤 처음부터 다시 하면 됩니다.

## 1. 현장 동의 받음

## 2. 예전 앱의 승인 요청 비우기

예전 앱의 승인 요청은 옮기면서 모두 '취소됨'으로 닫습니다(새 앱에서 이어서 처리할 수 없어서). 관리자 페이지의 승인 대기를 먼저 모두 승인하거나 거부해 두세요.

## 3. 가짜 데이터로 연습하기

개발 PC에서, 버려도 되는 DB로 한 번 끝까지 해 봅니다. 가짜 내보내기에는 예전 앱 데이터에 있는 여러 모양(엑셀로 올린 성별·생년월일, UTC로 적힌 방문 날짜, 지워진 고객의 제공 기록 등)이 일부러 들어 있습니다.

```powershell
# 개발 PC, 저장소 폴더. 연습용 DB를 새로 만든다.
createdb -h 127.0.0.1 -U postgres pos_legacy_practice
$env:POS_ENV_FILE = "C:\없는\파일.env"
$env:DATABASE_URL = "postgres://postgres:암호@127.0.0.1:5432/pos_legacy_practice"
npm run pos -- migrate
npm run pos -- legacy-fake C:\temp\fake-export
npm run pos -- import-legacy C:\temp\fake-export --practice --report C:\temp\fake-report.json
npm run pos -- verify-legacy C:\temp\fake-export
dropdb -h 127.0.0.1 -U postgres pos_legacy_practice
```

가짜 내보내기는 `--practice`를 붙여야 넣습니다. `--practice`는 이름이 `_practice`로 끝나는 DB에만 넣고, `DATABASE_URL`을 설정 파일(`pos.env`, `.env`)이 아니라 이 창에서 직접 정했을 때만, 그리고 이 PC의 설치 설정(`pos.env`)과 다른 DB일 때만 넣습니다(새로 설치해 아직 비어 있는 실제 서버 DB에 가짜 데이터가 들어가지 않게). 아니면 아무것도 쓰기 전에 멈춥니다. `verify-legacy`가 "모두 맞아요"로 끝나면 됩니다. 같은 일을 자동 테스트(`server/test/legacy.test.ts`)도 매번 합니다.

화면을 두루 볼 데이터가 필요하면 `pos legacy-fake <폴더> --demo`로 시험용 합성 데이터(고객 150명, 여섯 달 치 제공 기록, 이상한 모양 없음)를 만듭니다. 이것만은 `--demo`로 시험 설치(`/TESTINSTALL=1`, `pos setup --test-install`)의 설치 DB에 넣을 수 있습니다(DB 이름을 입력해 확인). 실제 메인 PC는 시험 설치가 아니라서 거부됩니다. 순서는 [시험 PC에 깔아 보기](try-on-windows.md)를 보세요.

## 4. 읽기 전용 서비스 계정 만들기

Firebase 콘솔(또는 Google Cloud 콘솔)에서 이 일에만 쓸 서비스 계정을 만듭니다.

- 역할은 **Cloud Datastore 뷰어**(`roles/datastore.viewer`) 하나만. 편집자·소유자 역할을 주지 마세요.
- 키(JSON)를 받아 메인 PC의 관리자만 읽는 폴더(`C:\pos-move`)에 둡니다. `C:\` 바로 아래에 만든 폴더는 그냥 두면 직원 계정도 읽으니, 순서표의 명령으로 먼저 막습니다. 저장소 폴더 안에 두지 마세요.

## 5. 내보내기

내보내기 도구는 앱과 따로 받습니다(앱에는 Firebase 패키지가 들어가지 않습니다). 메인 PC에는 npm이 없으므로, 필요한 것을 모두 넣은 `FoodBankPOS-migration-<버전>.zip`을 앱과 같은 [릴리스](https://github.com/Just-Simple0/FoodBank-POS/releases/latest)에서 받아 풀고, 앱에 든 `node.exe`로 돌립니다. 메인 PC의 관리자 권한 PowerShell에서:

```powershell
tar -xf (Get-Item "$HOME\Downloads\FoodBankPOS-migration-*.zip").FullName -C C:\pos-move
cd C:\pos-move\tool
$node = "C:\Program Files\FoodBankPOS\node\node.exe"
$env:GOOGLE_APPLICATION_CREDENTIALS = "C:\pos-move\key.json"
& $node export.mjs --count
```

첫 줄에 어느 Firebase 프로젝트에서 읽는지 나옵니다. 고객이 하나도 없는 프로젝트면(다른 프로젝트의 키) 멈춥니다.

`--count`는 문서 수만 셉니다. 합계가 내보내기 때 읽는 횟수와 거의 같으니, 예전 앱이 무료 요금제라면 그날 이미 쓴 것까지 더해 하루 읽기 한도(5만 회)를 넘지 않는지 봅니다. 한도는 [태평양 시각 자정쯤](https://firebase.google.com/docs/firestore/quotas) 풀리고(한국 시각 겨울 오후 5시, 여름 오후 4시), 다 쓰면 예전 앱도 그때까지 멈출 수 있습니다. "이 도구가 모르는 컬렉션"이 나오면 예전 앱에 새로 생긴 것이니, 옮겨야 하는지 확인하고 도구를 고친 뒤 다시 합니다.

예전 앱을 아무도 쓰지 않는 시간에 내보냅니다(내보낸 뒤 예전 앱에 들어온 기록은 옮겨지지 않습니다). 직원에게 이 시간부터는 새 앱만 쓰도록 알려 둡니다.

```powershell
& $node export.mjs --out C:\pos-move\legacy-export
```

`--out`에는 아직 없는 폴더를 줍니다(위 폴더 `C:\pos-move`은 있어야 합니다). 도구가 폴더를 만들고 물려받는 권한을 끊어 지금 계정·SYSTEM·Administrators만 열 수 있게 막은 뒤 씁니다. 막았는지 확인하지 못하면 만든 빈 폴더를 지우고, Firestore 문서를 읽기 전에 멈춥니다. 컬렉션마다 `이름.jsonl`이 생기고, 다 쓴 뒤 마지막에 파일별 건수를 적은 `manifest.json`이 생깁니다. 옮기기와 확인은 파일이 빠졌거나 줄 수가 건수와 다르면(복사가 덜 됐거나 잘림) 멈추니, 그때는 폴더를 처음부터 다시 복사합니다.

## 6. 앱 멈추고 백업

```powershell
pos service status
Stop-Service FoodBankPOS     # 앱만 멈춘다. PostgreSQL은 켜 둔다.
pos backup
```

## 7. 옮기기

```powershell
cd C:\pos-move
pos import-legacy C:\pos-move\legacy-export
```

- 넣은 개수와 '확인할 것'(아래 9번)을 보여 주고, 같은 내용을 `legacy-import-report.json`에 남깁니다(보고서 파일을 먼저 만들 수 있어야 시작합니다). 보고서에는 개수와 새 DB 번호(또는 파일 줄 번호)만 있고 이름·전화 같은 개인정보는 없습니다. 이미 있는 보고서 파일은 덮어쓰지 않으니, 다시 할 때는 지우거나 `--report`로 다른 이름을 줍니다. 보고서가 빈 파일로 남아 있으면 옮기기가 도중에 멈춘 것이고, DB에 들어갔는지는 그 파일로 알 수 없습니다. 먼저 `pos verify-legacy`로 확인하고, 아무것도 들어가지 않았을 때만 지우고 다시 합니다(이미 들어간 DB에는 넣기가 거부됩니다).
- 예전 계정은 기록을 잇는 데만 옮깁니다. 사용 중지 상태라 직원 고르기에 나오지 않고, 계정 목록에도 보이지 않습니다. 새 앱에서 쓸 직원은 책임자가 관리 화면에서 이름과 임시 PIN으로 만듭니다.
- 예전 로그인 기록은 옮기지 않습니다(내보내기 도구도 읽지 않습니다). 예전 도구로 내보낸 폴더에 `users__logins.jsonl`이 있으면 개수만 보고서(`not_imported.users__logins`)에 남깁니다.
- 예전 기록(고객 기록·관리자 작업)은 감사 기록의 '전체'에 '예전 앱: …'으로 보입니다.

## 8. 맞춰 보기

```powershell
pos verify-legacy C:\pos-move\legacy-export
```

고객·상품·제공·승인 요청 하나하나가 옮겨졌는지, 점수 합과 품목 수량 합, 달마다 제공 건수, 제공한 날의 방문, 모든 고객의 전화와 비고, 고객 몇 명의 이름·생년월일·구분을 내보낸 파일과 견줍니다. `--sample <수>`로 견줄 고객 수를 바꿉니다(기본 30).

- **맞음**: 같습니다.
- **참고**: 예전 앱의 캐시(`stats_daily`)나 예전 오류 때문에 달라도 되는 항목입니다. 실패로 세지 않습니다.
- **다름**: 하나라도 있으면 끝에 알리고 실패로 끝납니다. 원인을 찾을 때까지 앱을 켜지 마세요. 되돌리려면 6번 백업을 되살립니다([설치 안내](install.md)의 백업 되살리기).

모두 맞으면 앱을 켜고, 화면에서 고객 몇 명과 최근 제공 내역을 예전 앱과 눈으로 견줘 봅니다.

```powershell
Start-Service FoodBankPOS
```

## 9. 보고서의 '확인할 것'

옮기면서 고치거나 넣지 않은 것입니다. 보고서의 `samples`에 새 DB 번호(들어가지 않은 것은 `파일:줄`)가 20개까지 있으니, 화면에서 찾아 필요하면 고칩니다.

고객의 전화·생년월일·성별·상태를 다 읽지 못하면 **예전 앱에 적힌 그대로 비고 끝에** `[예전 앱에 적힌 것] …`으로 남깁니다. 예전 앱을 지운 뒤에도 볼 수 있으니, 그 고객을 만날 때 고치고 그 줄을 지우면 됩니다. +82로 적힌 번호와 엑셀에서 앞의 0이 빠진 휴대번호는 고쳐서 전화 칸에 넣습니다.

| 이름 | 뜻 |
|---|---|
| `users.same_uid_skipped` | 같은 uid의 예전 계정 문서가 둘 이상(처음 것만 넣음, 파일 줄 번호) |
| `users.same_email` | 같은 이메일을 쓰는 예전 계정이 둘 이상(모두 넣고, 이메일로 찾을 때는 처음 계정) |
| `products.bad_price_skipped` | 가격을 읽을 수 없거나 0~999.5 밖인 상품(넣지 않음, 파일 줄 번호) |
| `products.no_name` | 이름이 빈 상품 |
| `products.price_not_half_point` | 가격이 0.5 단위가 아닌 상품(소수 첫째 자리까지 넣음) |
| `products.same_barcode` | 바코드가 같은 상품이 둘 이상(모두 넣음, 상품 화면의 "바코드 겹침"으로 정리) |
| `category_policies.empty_or_same_category_skipped` | 분류 이름이 비었거나 겹치는 정책(넣지 않음) |
| `category_policies.unknown_mode_as_category` | 모르는 정책 방식(예전 앱처럼 분류 기준으로) |
| `customers.no_name` | 이름이 빈 고객 |
| `customers.no_birth` | 생년월일이 빈 고객 |
| `customers.birth_yymmdd_set_empty` | 생년월일이 6자리라 세기를 알 수 없어 비움 |
| `customers.birth_excel_number_set_empty` | 생년월일이 엑셀 날짜 번호라 비움 |
| `customers.birth_not_a_date_set_empty` | 생년월일 8자리가 없는 날짜라 비움 |
| `customers.birth_unreadable_set_empty` | 생년월일을 읽을 수 없어 비움 |
| `customers.unknown_gender_set_empty` | 성별을 알 수 없어 비움 |
| `customers.unknown_status_set_to_중단` | 상태를 알 수 없어 '중단'으로(값별 개수는 보고서 counts) |
| `customers.extra_phones_dropped` | 전화번호가 셋 이상이라 둘만 전화 칸에 넣음(나머지는 비고에) |
| `customers.phone_kept_in_note` | 전화 칸에 번호로 읽지 못한 글이 있음(지역번호 없는 번호, 1588 번호, "딸" 같은 덧붙임 등). 적힌 그대로 비고에 남김 |
| `customers.rrn_like_text_removed` | 주민번호처럼 보이는 글자를 지움(이름·지역·주소·메모·이용자구분·분류) |
| `customers.same_name_birth` | 이름과 생년월일이 같은 고객 묶음(합치지 않음) |
| `customers.no_updated_at` | 수정 시각이 없는 고객 |
| `customers.created_at_set_to_import_time` | 만든 시각을 알 수 없어 옮긴 시각으로 |
| `visits.bad_date_skipped` | 날짜를 읽을 수 없는 방문(넣지 않음) |
| `visits.same_day_twice_skipped` | 같은 고객 같은 날 방문이 둘 이상(하나만) |
| `visits.period_key_fixed` | 방문 기간 표시를 날짜에 맞게 고침 |
| `visits.customer_map_bad_date_skipped` | 고객 문서의 방문 날짜를 읽을 수 없음(넣지 않음) |
| `visits.customer_map_period_key_mismatch` | 고객 문서의 방문 날짜가 기간 표시와 다름 |
| `visits.customer_map_utc_day_merged` | 예전 앱의 하루 밀린 방문 날짜를 제공 날짜에 맞춤 |
| `visits.restored_from_provision` | 제공은 있는데 방문이 없어 제공 날짜로 방문을 채움 |
| `provisions.no_time_skipped` | 시각이 없는 제공(넣지 않음, 파일 줄 번호) |
| `provisions.item_sum_too_big_skipped` | 품목 합이 DB 합계 칸(999999.9)을 넘는 제공(넣지 않음, 파일 줄 번호) |
| `provisions.no_customer` | 고객이 적히지 않은 제공 |
| `provisions.customer_gone` | 고객이 지워진 제공(고객 없이 넣음) |
| `provisions.no_total_used_item_sum` | 합계가 없거나 읽을 수 없어 품목 합으로 |
| `provisions.total_differs_from_items` | 합계가 품목 합과 다름(예전 합계 유지) |
| `provisions.zero_total_with_items` | 품목은 있는데 합계가 0 |
| `provisions.total_over_limit` | 합계가 30점을 넘음 |
| `provisions.quarter_key_fixed_to_kst` | 분기 표시를 한국 시각에 맞게 고침 |
| `provisions.item_product_gone` | 지워진 상품이 들어 있는 제공 |
| `provisions.handler_not_a_legacy_account` | 처리한 사람이 예전 계정 목록에 없음(이메일은 그대로 표시) |
| `provisions.rrn_like_text_removed` | 제공 기록의 고객 이름에서 주민번호처럼 보이는 글자를 지움 |
| `items.bad_quantity_set_to_1` | 품목 수량이 1~999 밖이라 1로 |
| `items.bad_price_set_to_0` | 품목 가격을 읽을 수 없거나 0~999.5 밖이라 0으로 |
| `items.price_not_half_point` | 품목 가격이 0.5 단위가 아님(소수 첫째 자리까지 넣음) |
| `lifelove.provision_without_customer_flag` | 생명사랑 제공인데 고객 표시가 없음 |
| `lifelove.customer_flag_without_provision` | 고객은 생명사랑 표시인데 생명사랑 제공이 없음 |
| `approvals.marked_approved_in_old_app` | 예전 앱에 '승인됨'으로 남은 요청(취소됨으로 닫음) |
| `approvals.rrn_like_text_removed` | 승인 요청 내용에서 주민번호처럼 보이는 글자를 지움 |
| `audit_logs.no_time_set_to_import_time` | 시각이 없는 기록(옮긴 시각으로) |
| `audit_logs.rrn_like_text_removed` | 예전 기록 내용에서 주민번호처럼 보이는 글자를 지움 |

옮기지 않는 컬렉션: `stats_daily`·`meta`·`adminCounters`(예전 앱의 계산용 캐시), `deletionRequests`(처리 화면이 없던 계정 삭제 요청), `sales`. 개수만 보고서에 남습니다.

## 10. 남겨 둘 것

- `stats_daily.jsonl`은 예전 앱이 날마다 센 방문 수 캐시입니다. 새 앱은 방문 기록에서 다시 세므로 쓰지 않지만, 나중에 숫자를 견줄 수 있게 이 파일 하나만 메인 PC의 관리자만 읽는 곳(백업과 같은 외장 디스크 등)에 보관합니다.
- `legacy-import-report.json`도 같이 보관합니다.

## 11. 지우기

모두 맞고 앱이 잘 돌면:

- 내보낸 폴더(`legacy-export`)를 지웁니다(10번에서 남긴 파일은 빼고). 고객 정보가 암호 없이 들어 있습니다. 휴지통도 비웁니다.
- 서비스 계정 키 파일을 지우고, Firebase/Google Cloud 콘솔에서 그 키와 서비스 계정을 지웁니다.
- 도구를 푼 폴더(`C:\pos-move`)를 통째로 지웁니다.
