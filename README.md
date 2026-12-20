# 🏢 최후의 아파트 1만 · `lastapt-10k`

> 팔로워 1명 = 1세대. **A~J동 × 100층 × 10호 = 10,000세대**.
> 빈 호수를 골라 **임시 입주권**을 받고, `@lastapt_10k` 팔로우 확인 후 **정식 입주권**으로 확정됩니다.

- 공개 사이트: `index.html`
- 관리자 콘솔: `admin.html` (비밀번호 인증)
- 순수 정적 HTML/CSS/JS → **GitHub Pages** 그대로 배포 가능
- 저장소는 **Mock(localStorage) / 로컬 서버 / Supabase / Google Apps Script** 4가지 어댑터

---

## 1. 폴더 구조

```
lastapt-10k/
├─ index.html                 # 공개 사이트 (배치도·청약·입주권 조회)
├─ admin.html                 # 관리자 콘솔 (승인·회수·CSV)
├─ assets/
│  ├─ css/app.css             # 공통 디자인 (다크/도시/아파트)
│  ├─ css/admin.css           # 관리자 전용
│  └─ js/
│     ├─ config.js            # ★ 저장소 선택 (backend)
│     ├─ db.js                # ★ DB 어댑터 4종 + 공통 규칙
│     ├─ card.js              # 입주권 카드 Canvas(1080×1440) → PNG
│     ├─ map3d.js             # 3D 단지 지도 (Canvas 2D 자체 구현, CDN 없음)
│     ├─ roles.js             # 자유 역할 키워드 분류·집계
│     ├─ app.js               # 공개 사이트 로직 (+ 기기 중복 차단)
│     └─ admin.js             # 관리자 로직
├─ server/
│  ├─ local_server.py         # 로컬 테스트 서버 (정적 파일 + /api)
│  └─ config.example.json     # 복사해서 config.json 으로 (로컬 관리자 비밀번호)
├─ supabase/schema.sql        # Supabase 테이블·RLS·RPC 함수 (IP 제한 포함)
├─ supabase/admin_update_resident.sql # 관리자 역할 수정·호실 이동 RPC
├─ supabase/admin_auth.sql    # 관리자 로그인 시도 제한 + 세션 토큰 (admin_auth_cleanup.sql 로 마무리)
├─ supabase/game_scores.sql   # 생존 게임 실시간 랭킹 테이블·RLS·submit_game_score RPC
├─ apps-script/Code.gs        # Google Sheets 백엔드
└─ tests/e2e.py               # Playwright E2E (mock 198개 · local 200개 체크)
```

## 2. 로컬에서 바로 실행

```bash
python3 server/local_server.py          # http://localhost:8081
# 관리자: http://localhost:8081/admin.html  (기본 비밀번호 lastapt1010)

# 비밀번호를 바꾸려면
cp server/config.example.json server/config.json   # adminKey 수정
```

- 서버 없이 화면만 보고 싶으면 `index.html`을 브라우저로 열어도 됩니다(기본 `backend: 'mock'` → localStorage).
- `?backend=local` 을 붙이면 로컬 서버 API를 사용합니다. (예: `http://localhost:8081/index.html?backend=local`)
- 데이터 파일: `server/data.json` (git 제외). 지우면 초기화됩니다.
- `server/config.json` 은 비밀번호가 들어가므로 저장소에 올리지 않습니다(.gitignore).

## 3. GitHub Pages 배포

1. 이 폴더를 `mspetter0/lastapt-10k` 의 `main` 에 push
2. 저장소 **Settings → Pages → Source: Deploy from a branch → `main` / `/ (root)`**
3. 주소: `https://mspetter0.github.io/lastapt-10k/`
   관리자: `https://mspetter0.github.io/lastapt-10k/admin.html`

> 현재 기본값은 `mock` 입니다. **mock은 방문자 브라우저에만 저장되므로** 여러 사람이 같은 명부를 보려면 아래 4번(Supabase) 또는 5번(GAS)을 연결해야 합니다.
> 로컬 서버는 GitHub Pages에서 돌릴 수 없습니다(정적 호스팅). 개발·검증용입니다.

## 4. Supabase 연결 (권장 · 무료 플랜)

1. https://supabase.com → New project (무료)
2. **SQL Editor** 에 `supabase/schema.sql` 전체를 붙여 실행
   - 파일 안 `CHANGE-ME-admin-key` 를 **관리자 비밀번호**로 먼저 바꿔 두세요.
3. **Project Settings → API** 에서 `Project URL` 과 `anon public` 키 복사
4. `assets/js/config.js` 수정

```js
window.LASTAPT_CONFIG = {
  backend: 'supabase',
  supabase: {
    url: 'https://xxxxxxxx.supabase.co',
    anonKey: 'eyJhbGciOi...'
  }
};
```

### 4-1. 생존 게임 실시간 랭킹 (`supabase/game_scores.sql`)

`/game/` 순위표는 세대별 점수를 서버에서 읽고 씁니다. 위 2번을 마친 뒤 **같은 SQL Editor 에
`supabase/game_scores.sql` 전체를 한 번 더 실행**하세요.

- `public.game_scores` — `resident_code`(PK) · `day` · `score` · `hp` · `mental` · `res_sum` · `item_value` · `updated_at`
  (입주민 1명당 1행, 플레이한 세대만 존재 = 나머지는 화면에서 `대기 중`)
- 읽기: `anon` 키로 `SELECT` 만 허용(RLS 공개 읽기)
- 쓰기: `rpc submit_game_score` 만 허용. 서버가 입주번호(`units` CONFIRMED)와 값 범위를 검증합니다.
  `game_scores` 에 대한 직접 `INSERT/UPDATE/DELETE` 권한은 회수되어 있습니다.

5. `admin.html` 에서 2번에서 정한 비밀번호로 로그인

**구조 요약**

| 항목 | 내용 |
| --- | --- |
| `units` | 세대 1건 = 신청 1건. `status` = `PENDING` / `CONFIRMED` / `REVOKED` |
| 중복 방지 | 부분 유니크 인덱스 2개 (살아있는 행만): `unit_code`, `handle` |
| 공개 읽기 | RLS 정책 `units_public_read` — `PENDING`·`CONFIRMED` 만 SELECT 허용 |
| 쓰기 | 테이블 직접 쓰기 정책 없음 → **RPC 함수만** 가능 |
| 관리자 | `app_config.admin_key` 와 요청 헤더 `x-admin-key` 비교 (`is_admin`) |
| 입주번호 | `resident_seq` 시퀀스 → `10K-0001` 형식 |

> 무료 플랜은 프로젝트가 일정 기간 미사용이면 일시정지될 수 있습니다. 관리자 페이지를 주 1회라도 열면 유지됩니다.

## 4-1. 중복 신청 방어 (기기 + IP)

부계정·연속 도배를 막기 위해 두 겁을 둡니다.

| 겁 | 어디서 | 내용 |
| --- | --- | --- |
| **기기(브라우저) 중복 차단** | `assets/js/app.js` + `localStorage` | 이 브라우저에서 이미 신청을 마쳤으면 다른 아이디로 새 신청할 때 안내 모달을 띄우고 막습니다. 기존 입주권 조회·카드 발급은 그대로 됩니다. 신청이 **회수·삭제되면 기록이 무효**가 되어 다시 신청할 수 있고, 신청 창에 그 사실을 안내합니다. |
| **IP 연속 신청 제한** | Supabase `apply_unit` / 로컬 서버 `/api` | 같은 IP에서 **최근 24시간 성공 신청 3건**을 넘으면 `IP_LIMIT`으로 거절합니다. 화면에는 「잠시 후 다시 신청할 수 있어요」 안내 창이 뜨고, 접속 IP와 한도가 함께 표시됩니다. |

- IP는 Supabase 게이트웨이가 붙이는 `sb-forwarded-for` 헤더로 읽습니다(`request_client_ip()`). 클라이언트가 `X-Forwarded-For`를 위조해도 실제 IP로 판정되는 것을 확인했습니다. 계산·기록은 DB 안(`apply_unit_core`)에서만 하며, `apply_unit_core`·`request_client_ip`는 anon 실행 권한이 없어 직접 호출로 우회할 수 없습니다.
- **한도 바꾸기** (관리자 SQL): `update public.app_config set apply_max_per_day = 5;` — `0`이면 제한 없음.
- **관리자 대리 배정(댓글 간편 입주)**: 관리자 페이지의 「⚡ 댓글 간편 입주」 패널을 쓰거나, SQL에서는 `select public.admin_assign('<관리자키>', '@핸들', '직업 / 도구', null, 'CONFIRMED');` (동을 직접 고르려면 4번째 인자에 `'D'`, 층 범위는 6·7번째 인자 1~100). 같은 핸들이 이미 있으면 `{ok:false, code:'HANDLE_TAKEN', existing:{…}}`를 돌려줍니다.
- **역할 · 호실(이사) 수정**: 콘솔 각 행의 `수정` 버튼 또는 SQL `select public.admin_update_resident('<관리자키>', '<행 uuid>', '직업 / 도구', null);` — 호실을 옮길 때는 4번째 인자에 `'E-72-3'` 형식을 줍니다. 역할만 바꾸면 입주번호·확정일·핸들이 그대로 유지되고, 호실 이동은 **비어 있는 호실만** 되며 사용 중이면 `UNIT_TAKEN`, 회수된 세대는 `NOT_ACTIVE`로 막힙니다. `game_scores` 는 입주번호 기준이라 이동해도 순위가 끊기지 않습니다.
- **가족·매장이 같은 와이파이를 써서 막혔을 때**: 안내 창에 표시된 IP를 받아 `select public.admin_reset_ip_limit('<관리자키>', '1.2.3.4');` 로 그 IP 기록만 지우면 바로 다시 신청할 수 있습니다. (전체 기록은 `select ip, count(*) from public.apply_attempts where created_at > now() - interval '24 hours' group by ip;`)
- 기록은 `apply_attempts`(IP·아이디·호수·시각)에만 남고 공개되지 않습니다(RLS + 권한 회수). 7일이 지난 기록은 신청할 때 자동 정리됩니다.
- 로컬 서버는 `server/config.json` 의 `applyMaxPerDay`(기본 3, `LASTAPT_IP_LIMIT` 환경변수로 덮어쓰기)를 씁니다. `X-Forwarded-For`가 있으면 마지막 홉을 접속 IP로 봅니다(테스트용).
- **Google Apps Script 백엔드는 접속 IP를 알 수 없어 IP 제한이 적용되지 않습니다**(기기 중복 차단만 동작). 실제 운영은 Supabase 권장.
- `mock` 은 데모라 브라우저 안에서 같은 규칙을 흉내 냅니다(`config.js` 의 `mock.maxPerDay`).

## 5. Google Apps Script + Sheets 연결 (대안)

1. 새 스프레드시트 → **확장 프로그램 → Apps Script**
2. `apps-script/Code.gs` 전체를 붙여넣기 → `setup()` 실행(권한 승인)
3. **배포 → 새 배포 → 웹 앱**
   - 실행 계정: **나**
   - 액세스 권한: **모든 사용자**
4. 배포 URL(`.../exec`)을 `config.js` 에

```js
window.LASTAPT_CONFIG = { backend: 'gas', gas: { url: 'https://script.google.com/macros/s/.../exec' } };
```

5. 관리자 비밀번호: **프로젝트 설정 → 스크립트 속성 → `ADMIN_KEY`** (기본 `lastapt1010`)

- 요청은 CORS preflight를 피하려고 `Content-Type: text/plain` 으로 전송합니다.
- 세대가 수천 건을 넘으면 시트 읽기 속도가 느려집니다(소규모 운영 권장).

## 6. 저장소 어댑터 (`db.js`)

모든 백엔드는 같은 인터페이스를 구현합니다. 새 저장소를 붙이려면 이 규칙만 맞추면 됩니다.

| 메서드 | 설명 |
| --- | --- |
| `listUnits()` | 살아있는 세대 전체 (`PENDING`+`CONFIRMED`) |
| `apply({dong,floor,unit,handle,role})` | 임시 입주권 발급 (`PENDING`) |
| `lookup(handle)` | 아이디로 내 입주권 조회 (회수 기록 포함) |
| `adminLogin(pw)` | 관리자 인증 |
| `adminList(status)` | `PENDING` / `CONFIRMED` / `REVOKED` / `ALL` |
| `adminApprove(ids)` | 정식 확정 + 입주번호 발급 |
| `adminAssign({handle,role,dong,status,minFloor,maxFloor})` | 관리자 대리 배정 — 부족한 동의 빈 호수를 랜덤으로 골라 바로 입주(1인 1세대 차단) |
| `adminRevoke(ids, mode)` | `revoke`=회수(기록 유지), `clear`=빈 호수로 복원(삭제) |
| `quota()` | 내 접속 IP의 24시간 신청 한도·사용량 (`{ip, limit, used, remaining}`) |

공통 규칙(모든 백엔드 동일):
- 아이디는 소문자 정규화, `@` 자동 부착, `^@[a-z0-9._]{2,30}$`
- 역할 2~60자 — 역할과 가져올 것을 **둘 다** 비우면(구분자 `/`·`·`만 적은 경우 포함) 신청을 막고, 신청 모달 위에 「역할과 가져올 것을 적어 주세요」 안내 창을 띄웁니다.
- 살아있는 신청 기준 **호수 1개 = 1건**, **아이디 1개 = 1건**
- 등급(화면 표시): 90~100F `ROYAL` / 65~89F `HIGH` / 35~64F `MIDDLE` / 1~34F `LOW` — 층 번호로 계산하는 4단계
- 저장용 `units.grade` 값은 기존 스키마·데이터 호환을 위해 `ROYAL`(90~100F) / `MIDDLE`(50~89F) / `BASE`(1~49F) 3값을 그대로 쓰고, 화면에는 절대 노출하지 않음
- 회수된 기록은 호수·아이디를 다시 사용할 수 있음

## 7. 입주권 카드

- Canvas 1080×1440 → `PNG로 저장` 버튼으로 다운로드 (`최후의아파트_입주권_임시_A-100-1.png`)
- 표기: 동·층·호, 등급, 아이디, 역할, 접수번호, 입주번호(정식), 발급일
- 상태별 색: 임시(앰버) / 정식(골드) / 회수(레드) + 워터마크
- 관리자 승인 후 본인 아이디로 `내 입주권` 조회 → **정식 카드 재발급** 가능

## 8. 관리자 콘솔

- **임시 대기**: 신청 목록, 아이디 복사(⧉), 인스타 바로 열기(↗), 개별/일괄 승인
- **정식 입주자**: 검색, 회수
- **회수**: 기록 삭제
- **통계**: 정식/임시/잔여/회수/총 세대
- **CSV 내보내기**: 현재 탭 기준, 엑셀에서 바로 열리는 UTF-8 BOM
- 회수 방식 선택: `입주권 회수(기록 유지)` 또는 `빈 호수로 복원(기록 삭제)`
- **댓글 간편 입주 (2026-12-11~)**: 인스타 댓글에 호수 없이 **직업·도구만** 남긴 팔로워를 관리자가 바로 입주시키는 패널
  - 아이디·역할 입력 → **동 자동(살아있는 세대가 가장 적은 동, 동률이면 랜덤)** 또는 동 지정 → **그 동의 빈 호실 중 하나를 랜덤** 배정
  - **층 범위** 선택(기본 전체 1~100F / 로열 90~100F / 고층 위주 65~100F / 저층 1~34F)
  - **정식 입주(기본)** 또는 **임시 대기** — 정식이면 입주번호(`10K-####`) 즉시 발급
  - **1인 1세대** — 이미 살아있는 세대가 있으면 기존 동·호수를 안내하고 차단
  - **금칙 표현 경고** — 성인·유흥/마약/폭력·자해/혐오·차별/불법 홍보 단어가 역할에 있으면 경고 후 관리자 확인을 받음
  - 공개 신청(`apply_unit`)의 **기기·IP 24시간 제한을 타지 않아** 여러 명을 연속 처리 가능
  - Supabase 는 서버 RPC `admin_assign`(동 선택·호실 추첨·입주번호 발급을 한 트랜잭션에서 처리)
- **역할 · 호실 수정 (2026-12-10~)**: 목록 각 행의 `수정` 버튼으로 직업·도구를 고치거나 비어 있는 호실로 옮깁니다.
  - **역할만 수정** — 입주번호·확정일·아이디·등급은 그대로, `role` 만 바뀝니다. 금칙 표현은 간편 입주와 같은 경고를 띄웁니다.
  - **호실 이동** — `호실 옮기기`를 켜고 동·층·호를 고릅니다. 목표 호실이 **공실일 때만** 되고, 이미 세대가 있으면 「이미 신청·입주된 호수입니다」로 막힙니다. 옮겨도 입주번호는 유지되고 등급만 새 층 기준으로 다시 계산됩니다.
  - 회수된 세대는 수정할 수 없고(`NOT_ACTIVE`), Supabase 는 서버 RPC `admin_update_resident` 가 행 잠금 + 공실 확인 + 한 행 UPDATE 를 원자적으로 처리합니다(RLS·관리자 키 검증 유지).

## 9. 공개 사이트 화면 구성

| 구역 | 내용 |
| --- | --- |
| **히어로** | 타이틀 · 현재 입주 카운터(`N / 10,000`) · `@아이디 내 호수 찾기` (짧게 유지) — **2글자 이상 입력하면 이름·역할 일부로 입주자를 찾아 입력창 아래에 추천** |
| **입주 배치도 (`#seatgrid`)** | 첫 화면에 바로 노출 — 101F 관리소장실 배너 · A~J동 탭 · 층 구간 · 번호 이동 · 100칸 호수표. 빈 칸을 바로 눌러 신청 |
| **입주 현황** | 정식/임시/잔여/로열층 카운터 |
| **APT MAP · 10,000** | A~J동 10개 동을 3D 야경으로 렌더. 마우스·터치로 회전, `전체 보기` / `101F 관리소장실`(맨 위 빨간 점), `100-4`·`F100-4` 호수 검색 → 해당 세대로 카메라 이동·하이라이트. 확정=금빛, 임시=초록, 빈 세대=은은한 회색 점 |
| **입주자가 모이면** | 1,000 / 5,000 / 10,000명 마일스톤 카드 + 실시간 게이지 (미달성은 🔒 LOCKED) |
| **세대 등급** | ROYAL 90~100F · HIGH 65~89F · MIDDLE 35~64F · LOW 1~34F 카드. 누르면 전체 층에서 해당 구역만 밝게 강조 |
| **역할 명단 · 입주 수칙** | 자유 역할을 키워드로 자동 분류(음식·기술·지휘·돌봄·의료·예술·운동·미스터리)해 집계. 분류별 접기/펼치기 |
| **안내 봇 빌딩이** | 우측 하단 캐릭터. 인스타 아이디를 넣으면 내 입주권·호수로 지도와 배치도를 안내 |

- 3D 지도는 외부 라이브러리/CDN 없이 `assets/js/map3d.js` 하나로 그립니다(오프라인·모바일 안정).
- 창문 점 색은 `state.units` 와 실시간 연동됩니다. 새 세대가 승인되면 다음 갱신(30초)에 자동으로 켜집니다.

## 10. 테스트

```bash
python3 tests/e2e.py            # mock + local 두 백엔드, 494개 체크 (mock 246 · local 248)
python3 tests/supabase_smoke.py # 실제 Supabase 연결 스모크 (비파괴, 19개 체크)
python3 tests/e2e.py --backend local
```

검증 범위: 임시 신청 → 카드 PNG(1080×1440) 다운로드 → 중복 호수/아이디 차단 → 관리자 오답/정답 로그인 → 아이디 복사·인스타 링크 → 승인·입주번호 발급 → 공개 반영 → 정식 카드 재발급 → CSV → 회수 → 빈 호수 복원 → 모바일 390×844 / PC 1440×900 레이아웃 겹침 0·가로 넘침 0.
**중복 신청 방어**: 같은 기기 다른 아이디 차단 모달(기존 세대·상태 표시, 새 신청 0건) → 같은 아이디는 기존 중복 안내 유지 → 회수 후 재신청 허용·안내 → 같은 IP 4번째 신청 `IP_LIMIT` 차단(접속 IP 표시, 새 신청 0건) → 한도에 걸려도 조회는 가능 → 다른 IP는 영향 없음 → 모바일에서 두 안내 창이 화면 안에 모두 보임.
새 UI: 3D 지도 렌더·드래그 회전·101F 표시·호수 검색 → 등급 카드 강조(100층 중 25층) → 마일스톤 3단계 → 역할 분류/집계 → 안내 봇 안내 → 중복 신청 안내 유지.
`내 호수 찾기` 부분 검색: 2글자 이상 → 이름(핸들)·역할 일부 일치 추천 목록(동·층·호수 + 정식/대기 뱃지) → 탭/↓·Enter 로 즉시 조회 → 정확 일치가 없으면 1건은 바로 열고 여러 건은 목록 안내 → 회수된 입주자는 제외.
**관리자 댓글 간편 입주**: 동별 현황 칩(가장 적은 동 강조) → 자동 배정(최소 동·랜덤 호실) → 정식 입주·입주번호 발급 → 동별 카운트 +1·목록 반영 → 같은 핸들( `@` 생략 포함) 1인 1세대 차단 + 기존 세대 안내 → 동 지정(E동)·임시 대기(입주번호 없음) → 층 범위 90~100F 준수 → 짧은 핸들·역할 안내 → 금칙 표현 경고(취소 시 배정 0건, 확인 시 배정) → 모바일 390×844 레이아웃 겹침·가로 넘침 0.
**관리자 역할·호실 수정**: 수정 창이 현재 역할로 채워짐 → 역할 변경(`소방관 / 소화기`)·목록 반영 → 입주번호·호실·상태 유지 → 호실 이동(`I-55-1`)·등급 재계산(MIDDLE) → 입주번호·역할 유지 → 사용 중인 호실로 이동 차단(DB 무변경) → 회수 세대 수정 거부(`NOT_ACTIVE`) → 모바일 390×844 수정 창이 화면 안에 들어옴 → 테스트 세대 정리.

## 11. 운영 주의

- **mock 모드는 데모 전용**입니다. `config.js`의 `mock.adminKey`는 소스에 그대로 보이므로 실제 운영에 쓰지 마세요.
- Supabase/GAS/로컬 서버의 관리자 비밀번호는 각 서비스 쪽에만 두고, 프런트엔드 코드에는 넣지 않습니다(입력값은 sessionStorage에만 보관).
- **관리자 로그인 시도 제한 (Supabase, `supabase/admin_auth.sql`)**: 비밀번호는 `admin_login` 에서만 확인합니다. 같은 IP에서 15분 안에 5번 틀리면 그 IP는 15분 잠기고, 모든 IP를 합쳐 15분 안에 20번 틀리면 전체가 15분 잠깁니다. 맞히면 12시간짜리 세션 토큰을 받아 sessionStorage에는 비밀번호 대신 토큰을 보관하고, 로그아웃하면 서버에서도 토큰을 지웁니다.
  - 적용: `admin_auth.sql` 실행 → 새 `db.js`·`admin.js` 배포 → 새 화면 로그인 확인 → `admin_auth_cleanup.sql` 실행(이때부터 admin_* 함수가 토큰만 받음).
  - 누군가 일부러 계속 틀리면 관리자 본인도 최대 15분 잠길 수 있습니다. 급하면 SQL Editor 에서 `delete from public.admin_login_failures;` 로 풀 수 있습니다.
- IP 한도는 **같은 와이파이를 쓰는 가족**도 함께 묶입니다(기본 3건/24시간). 필요하면 `app_config.apply_max_per_day`로 올리거나 `admin_reset_ip_limit`으로 풀어 주세요.
- 기기 중복 차단은 브라우저 저장소를 지우면 풀리는 **가벼운 방어**입니다. 저장소를 지워도 IP 한도(3건/24시간)가 남아 도배를 막습니다.
- 공개 명부에 **인스타그램 아이디와 역할**이 노출됩니다. 신청 화면과 인스타 공지에 이 점을 안내하세요.
- 인스타그램 API로 팔로우 상태를 자동 확인할 수 없어 **승인은 수동**입니다(요청서의 “운영자가 확인 후 클릭 1번” 방식).
- 1만 세대가 차면 2단지 확장을 염두에 두고 `units.dong` 을 `A~J` 로 제한해 두었습니다.

---

문의·수정: 「최후의 아파트 1만」 운영 계정 `@lastapt_10k`
