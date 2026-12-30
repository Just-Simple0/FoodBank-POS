<p align="center"><img src="docs/images/icon.png" width="104" alt="장바구니와 대파 모양의 FoodBank POS 아이콘"></p>

<h1 align="center">FoodBank POS</h1>

<p align="center">
  <b>푸드마켓 창구를 위한 POS</b><br>
  고객을 찾고, 물품을 담고, 제공을 기록하는 일을 한 화면에서 해요.<br>
  사무실 Windows PC 한 대에 깔면 되고, 고객 정보는 그 PC에 저장돼요.
</p>

<p align="center">
  <a href="https://github.com/Just-Simple0/FoodBank-POS/releases/latest"><b>설치 파일 받기</b></a> ·
  <a href="docs/guide/메인PC.md">설치 따라 하기</a> ·
  <a href="docs/manual/staff.pdf">담당자 설명서</a> ·
  <a href="docs/manual/manager.pdf">책임자 설명서</a>
</p>

<p align="center">
  <a href="https://github.com/Just-Simple0/FoodBank-POS/releases/latest"><img src="https://img.shields.io/github/v/release/Just-Simple0/FoodBank-POS?label=%EC%B5%9C%EC%8B%A0%20%EB%B2%84%EC%A0%84&color=237a33" alt="최신 버전"></a>
  <a href="https://github.com/Just-Simple0/FoodBank-POS/actions/workflows/ci.yml"><img src="https://github.com/Just-Simple0/FoodBank-POS/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI 결과"></a>
  <img src="https://img.shields.io/badge/Windows-10%20%C2%B7%2011-237a33" alt="Windows 10, 11">
</p>

<p align="center"><img src="docs/images/counter.png" alt="창구 화면. 왼쪽에 대기 고객, 가운데에 담은 물품, 오른쪽에 30점 가운데 15.5점을 쓴 점수판이 보여요."></p>

## 이런 일을 해요

- **창구:** 고객마다 따로 담고, 바코드를 찍거나 이름으로 물품을 찾아요. 30점 한도, 한 달에 한 번, 분류마다 정한 개수는 앱이 대신 세요.
- **고객과 상품:** 이름 몇 글자로 찾고, 엑셀로 한꺼번에 올려요. 바코드가 없는 상품은 만들어서 인쇄해요.
- **기록:** 제공 내역, 방문 일자, 생명사랑을 기간별로 보고 엑셀로 받아요.
- **관리:** 책임자가 승인 요청, 직원, PC, 백업을 한곳에서 봐요.

<p align="center">
  <img src="docs/images/pick.png" width="410" alt="이름 고르고 PIN만. 직원 이름을 고르는 화면이에요.">
  <img src="docs/images/approve.png" width="410" alt="중요한 변경은 승인받고. 담당자의 고객 수정 요청에서 지금 값과 바꿀 값을 견줘 보는 화면이에요.">
  <img src="docs/images/today.png" width="410" alt="오늘 상황을 한눈에. 최근 10영업일의 이용 고객 수를 보여 주는 그래프예요.">
  <img src="docs/images/excel.png" width="410" alt="보고 자료는 엑셀로. 기간을 골라 제공 내역과 방문 기록을 엑셀로 받는 화면이에요.">
</p>

<p align="center"><sub>그림 속 이름과 번호는 모두 지어낸 거예요.</sub></p>

## 어떻게 돌아가나요

사무실에 늘 켜 두는 PC 한 대가 **메인 PC**예요. 앱과 데이터가 모두 여기에 있고, 다른 PC와 태블릿은 브라우저로 열어요.

```mermaid
flowchart LR
  A["메인 PC의 브라우저"] --> S
  B["등록한 다른 PC·태블릿"] -- HTTPS --> S
  subgraph main["메인 PC"]
    S["FoodBank POS"] --> D[("PostgreSQL")]
  end
  D -- "매일 밤, 암호화" --> K["백업 폴더"]
```

- **등록한 PC만 열려요.** 다른 PC는 책임자가 만든 등록 링크를 한 번 열어야 쓸 수 있고, 그 전에는 아무것도 보이지 않아요. 다른 PC에서 쓰는 기능은 켰을 때만 열려요.
- **직원마다 자기 PIN으로 들어가요.** 자리를 비우면 저절로 잠겨요.
- **기록이나 고객을 앱이 마음대로 지우지 않아요.** 지울 때가 되면 책임자에게 알리고, 책임자가 확인한 뒤에 지워요.

## 설치하기

1. [최신 릴리스](https://github.com/Just-Simple0/FoodBank-POS/releases/latest)에서 `FoodBankPOS-Setup-버전.exe`를 받아 메인 PC에서 실행해요.
2. 설치 화면을 따라 첫 책임자의 이름과 PIN, 백업 폴더를 정해요. 앱에 필요한 것은 함께 깔려요. 다른 PC에서도 쓰려면 Tailscale이 더 필요한데, 설치 화면이 이어서 도와줘요.
3. 바탕화면의 **FoodBank POS**를 열고, 이름을 고른 다음 PIN을 넣어요.

"Windows의 PC 보호" 창이 뜨면 **추가 정보**를 누르고 **실행**을 누르세요. 설치 파일에 코드 서명이 없어서 나오는 안내예요.

| 무엇을 하려는지 | 볼 문서 |
|---|---|
| 메인 PC에 처음 설치하기 | [메인 PC 준비하기](docs/guide/메인PC.md) |
| 다른 PC나 태블릿에서 쓰기 | [다른 PC에서 쓰기](docs/guide/직원PC.md) |
| 화면 쓰는 법 익히기 | [담당자 설명서](docs/manual/staff.pdf), [책임자 설명서](docs/manual/manager.pdf) |
| 백업 되살리기, 업데이트, 문제 풀기 | [설치·운영 안내](docs/install.md) |
| 버전마다 달라진 것 보기 | [바뀐 점](CHANGELOG.md) |

## 개발하기

Node.js, Express, PostgreSQL로 만든 서버와 React, Vite, Tailwind CSS로 만든 화면이 한 저장소에 있어요. Node.js 22.22 이상과 PostgreSQL 16이 필요해요.

- [개발 안내](docs/development.md): 실행, 가짜 데이터로 화면 보기, 테스트, `pos` 명령
- [설계](docs/design.md): 접속 방식, 데이터 구조, 화면을 이렇게 만든 까닭
- [작업 규칙](AGENTS.md): 이 저장소에 코드를 올릴 때 지키는 것

**이 저장소에는 실제 고객 데이터나 비밀값을 올리지 않아요.** 테스트와 화면 그림에는 가짜 데이터만 써요.
