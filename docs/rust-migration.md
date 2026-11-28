# Rust 핵심부 이전 계획

목표: Discord와 직접 대화하는 화면 계층은 **TypeScript**로 두고, 규칙·저장·외부 API·예약 작업은 **Rust** 서비스로 옮긴다. 운영 중인 SQLite 파일은 그대로 이어서 쓴다.

## 경계

```text
Discord ──▶ bot (TypeScript, discord.js)              core (Rust, axum)
            ├─ commands.ts   명령 정의                  ├─ 파티·캐릭터 규칙 (service)
            ├─ interactions  버튼·모달 라우팅   HTTP    ├─ SQLite 저장·영수증 (repository)
            ├─ views         임베드·컴포넌트  ───────▶  ├─ 결정석 가격·분배 (revenue)
            ├─ access        채널 참가자 확인   JSON    ├─ 보스 기록·히스토리 (records)
            └─ board         관리판 갱신                ├─ 스펙·스케줄러 수집 (specs, nexon)
                                                        ├─ 개인 API 키 암호화 (connections)
                                                        └─ 일정·투표·알림 예약 (schedule)
```

- **TypeScript 계층**: Discord에서 받은 입력을 읽고, 참가자·권한을 Discord에서 직접 확인한 뒤 `Ctx`(서버·채널·사용자·관리 권한·참가자 목록)를 만들어 core에 넘긴다. 화면은 core가 돌려준 JSON으로 그린다.
- **Rust core**: Discord를 모른다. `Ctx`를 받아 규칙을 검사하고 저장한다. 넥슨 API 호출과 키 복호화는 core 안에서만 일어난다.
- **연결**: 같은 compose 프로젝트의 내부 네트워크로 HTTP/JSON 통신을 하고, 포트는 외부에 열지 않는다. 요청마다 `request_id`를 실어 지금의 영수증(중복 방지) 방식을 그대로 쓴다.
- **계약**: `src/types.ts`와 각 모듈이 내보내는 타입(`Party`, `Distribution`, `BossRecord`, `Schedule` …)이 JSON 형태의 기준이다. Rust 쪽은 같은 이름의 `serde` 구조체로 맞춘다.

## 단계

| 단계 | 내용 | 확인 |
|---|---|---|
| 1 | JS → TypeScript 변환, 동작 변경 없음 (이 PR) | 테스트 175개, `pnpm typecheck` |
| 2 | `core/` Rust 작업공간 추가: 카탈로그·가격표·분배 계산(`revenue`)을 순수 함수로 옮기고, TS 테스트와 같은 값을 내는지 비교 테스트 | `cargo test`, 같은 입력에 같은 출력 |
| 3 | core HTTP 서버와 SQLite 연결(`rusqlite`, WAL, `user_version` 확인). 파티·캐릭터(`service`, `repository`)를 옮기고 TS는 HTTP 클라이언트로 교체 | 기존 DB 사본으로 읽기·쓰기 회귀 테스트 |
| 4 | 보스 기록·스펙·개인 키(`records`, `specs`, `connections`, `nexon`) 이전. AES-GCM 봉인 형식과 AAD는 그대로 유지해 기존 키를 다시 등록하지 않아도 되게 함 | 기존 봉인 값 복호화 테스트 |
| 5 | 일정·예약 작업(`schedule`, `schedule-worker`) 이전. 알림 전송은 core가 "보낼 작업" 목록을 주고 TS가 Discord로 보낸 뒤 결과를 알려 주는 방식 | 재시작 중 전송 결과 미확인(`unknown`) 처리 유지 |
| 6 | TS에서 옮겨 간 도메인 코드와 테스트 삭제, 배포 파일 정리 | 전체 흐름 수동 확인 |

각 단계는 따로 배포할 수 있게 하고, 옮기는 중에는 같은 SQLite 파일을 한쪽만 쓰도록 모듈 단위로 소유권을 넘긴다.

## 배포 변경 (3단계부터)

- `compose.yaml`에 `core` 서비스를 추가하고 `bot`이 `core`의 헬스체크를 기다리게 한다. DB 볼륨(`shared/data`)은 `core`만 마운트한다.
- `API_KEY_ENCRYPTION_KEY`는 `core`에만 전달한다. `DISCORD_TOKEN`은 `bot`에만 전달한다.
- 백업 스크립트(`scripts/backup.ts`)는 DB를 가진 `core` 컨테이너에서 실행하도록 옮긴다.
