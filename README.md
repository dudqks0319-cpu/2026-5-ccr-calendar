# 2026 5월 CCR 캘린더

급여, 출퇴근, 승인 기능 없이 CCR 근무 순번과 달력 출력에 집중한 로컬 저장형 웹앱입니다.

## 포함 기능

- 2026년 4월/5월 A조 사진 기준 검증 프리셋
- 2026년 6월 A조 순번 프리셋
- CCR 전반/후반 순번 자동 배정
- 월별 C조 표시와 주간/야간 주차 표시
- 자재담당자 제외 규칙
- 토요일 기본 OFF, 생산특근 예외, 날짜별 수동 변경
- 내판실러 안착불량 14일 로테이션
- 컨베어/로보트/주설비 2주 팀 라벨 로테이션
- A/B/C/D/E C조의 로보트팀, 주설비팀, 컨베어팀별 팀원 설정
- 월 메모, 검색, 통계
- PDF, Excel 호환 파일, 인쇄
- 브라우저 localStorage 자동저장
- Vercel + Neon Postgres 저장키 기반 서버 저장
- 로컬 JSON 파일 저장 모드
- JSON 백업 내보내기/불러오기
- Windows Electron 앱 패키징

## 실행

```bash
npm install
npm run dev
```

브라우저에서 `http://127.0.0.1:5173/` 또는 터미널에 표시되는 주소를 엽니다.

## 빌드와 검증

```bash
npm test
npm run build
npm audit
```

`dist/index.html`은 정적 파일 경로가 상대 경로로 생성되도록 설정되어 있어, 빌드 후 정적 호스팅이나 파일 실행에 사용할 수 있습니다.

## Vercel + Neon 서버 저장

로그인 없이 저장키로 서버에 수동 저장하는 MVP 기능입니다. 기존 localStorage 자동저장과 JSON 백업은 그대로 유지됩니다.

필요 환경변수:

```bash
DATABASE_URL=
SERVER_SAVE_MAX_BYTES=500000
```

Neon SQL Editor에서 `database/schema.sql`을 실행하거나, 첫 API 요청 시 서버 함수가 아래 테이블을 자동 생성합니다.

```sql
CREATE TABLE IF NOT EXISTS ccr_calendar_saves (
  save_key text PRIMARY KEY,
  pin_hash text NULL,
  state_json jsonb NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ccr_calendar_pin_failures (
  save_key text NOT NULL,
  client_key text NOT NULL,
  failure_count integer NOT NULL DEFAULT 0,
  blocked_until timestamptz NULL,
  window_started_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (save_key, client_key)
);
```

API:

- `POST /api/saves/create`
- `POST /api/saves/load`
- `PUT /api/saves/:saveKey`

주의:

- `DATABASE_URL`은 Vercel 환경변수에만 넣고 클라이언트 코드에는 넣지 않습니다.
- PIN은 선택 기능이지만 6자리 이상 사용을 권장합니다. 원문은 저장하지 않고 Node `scrypt` 해시로 저장합니다.
- PIN은 URL query에 넣지 않고 `POST /api/saves/load` 본문으로만 보냅니다.
- 잘못된 PIN은 `saveKey + IP` 기준 5회 실패 시 10분간 `429`로 차단합니다.
- 수정 저장은 서버 `revision`을 확인하며, 다른 사용자가 먼저 저장한 경우 `409 Conflict`를 반환합니다.
- 저장키를 잃어버리면 복구할 수 없으므로 JSON 백업도 함께 보관하세요.

## 단일 HTML

```bash
npm run build:single
```

생성 파일:

```text
CCR캘린더_단일파일.html
```

이 파일 하나만 다른 PC로 전달해도 실행할 수 있습니다. 다만 브라우저 캐시나 localStorage가 자동 삭제되는 PC에서는 `백업/복원` 화면의 `로컬 파일 자동저장`에서 JSON 저장 파일을 연결하세요.

## Windows 앱 빌드

Windows 실행 파일은 GitHub Actions에서 만드는 방식을 권장합니다.

1. GitHub 저장소의 `Actions` 탭으로 이동
2. `Build Windows Electron App` 선택
3. `Run workflow` 실행
4. 완료 후 `CCR-Calendar-Windows-Portable` artifact 다운로드
5. 압축을 풀고 `CCR-Calendar-Windows-Portable-0.1.0.exe` 실행

로컬에서 Electron 앱을 확인할 때:

```bash
npm run electron:start
```

Windows portable exe 빌드 명령:

```bash
npm run electron:dist:win
```

macOS에서 Windows exe를 직접 빌드하려면 Electron 런타임 다운로드와 Windows 패키징 환경이 필요하므로, 실제 배포 파일은 GitHub Actions의 Windows runner에서 만드는 것이 가장 안정적입니다.

## 기본 데이터

앱을 처음 열면 2026년 6월 A조 화면으로 시작합니다.

- 제목: `2026년 6월 A조`
- C조: `민성 서용 재령`
- 메모: 사진 기준 협정 메모
- 저장 키: `ccr_calendar_v2`

6월 프리셋은 2026년 5월 30일 후반 `동인` 다음 순번부터 이어지며, 6월 토요일 생산특근은 없는 것으로 처리합니다. 2026년 6월 3일은 지방선거, 6월 6일은 현충일로 휴무 표시합니다.

사진 검증용 월별 데이터:

- `2026-04` C조: `선우 영빈 우용`
- `2026-05` C조: `민성 서용 재령`
- 토요일은 기본 OFF이며, `saturdayOvertime`이 켜진 토요일만 근무일로 처리합니다.
- 2주 팀 라벨은 `2026-04-06`부터 `컨베어 → 로보트 → 주설비` 순서로 계산합니다.

이미 브라우저에 저장된 값이 있으면 기존 localStorage 값이 우선 적용됩니다. 초기 화면을 다시 보려면 앱의 초기화 기능을 사용하거나 브라우저 저장 데이터를 지우면 됩니다.



## 저장과 복원 안전 동작

- 서버 저장은 저장키와 기준 revision을 같은 SQL UPDATE 조건에서 검사합니다. 같은 revision을 두 기기가 동시에 저장하면 한 요청만 성공하며 다른 요청은 409를 반환합니다.
- 로컬 JSON 자동저장과 수동 저장은 같은 큐에서 차례로 끝납니다. 앞선 저장이 실패해도 다음 변경은 저장을 다시 시도합니다.
- 날짜 수정의 **이 날짜 기본값 복원**은 해당 날짜의 기본 프리셋을 즉시 적용합니다. 프리셋이 없는 날짜는 그 날짜의 사용자 수정을 제거합니다. 새로고침과 백업 복원 후에도 같은 결과를 유지합니다.
- JSON 파일, 연결할 로컬 파일, 서버 근무표를 불러올 때 기본 구조를 검사합니다. 기존 version 2 백업에 새 기능 필드가 없으면 기본값으로 보완합니다.
- 파일/서버 복원 전에 현재 상태 한 벌을 브라우저에 보관합니다. 백업/복원 화면의 **마지막 복원 직전 근무표 내보내기**로 내려받을 수 있습니다. 다음 복원 시 교체되는 한 벌의 사본이며, 브라우저 데이터가 삭제되면 함께 사라지므로 중요한 근무표는 별도 JSON 파일로 보관하세요.
