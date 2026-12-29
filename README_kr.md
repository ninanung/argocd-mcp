# argocd-mcp

[![license](https://img.shields.io/github/license/ninanung/argocd-mcp.svg)](./LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg)](https://nodejs.org)

Argo CD를 MCP(Model Context Protocol) 서버로 제공해, 앱을 자연어로 조회하고 배포합니다. 앱 이름, 파드 해시, 이력 번호를 직접 찾지 않고 "지금 sync하면 뭐가 바뀌어?", "새 버전 파드에서 에러 찾아줘", "쇼핑몰 배포해줘"처럼 말하면 됩니다.

조회는 서버를 등록하면 바로 됩니다. sync, promote, 롤백은 기본으로 꺼져 있고 [허용한 앱](#변경-허용)에만 할 수 있습니다. 변경할 때는 무엇이 바뀌는지 미리보기로 먼저 확인합니다.

[English README](./README.md)

## 설치 및 설정

Node.js 22 이상이 필요합니다. Argo CD v3.0과 v3.4에서 확인했습니다([자세히](#안전장치-및-제약)). npm에는 아직 배포하지 않아 소스에서 빌드합니다.

### 1. 빌드

```bash
git clone https://github.com/ninanung/argocd-mcp.git
cd argocd-mcp
npm install
npm run build
```

### 2. Argo CD 서버 등록

`~/.argocd-mcp/instances.json`에 Argo CD 주소를 원하는 이름으로 등록합니다. 처음에는 1개만 있어도 됩니다. 파일에 인증 정보가 없으면 브라우저에서 SSO로 로그인합니다.

```json
{
  "default": "dev",
  "instances": [
    { "name": "dev", "url": "https://argocd-dev.example.com" },
    { "name": "prod", "url": "https://argocd.example.com" }
  ]
}
```

모든 필드와 규칙은 [여러 Argo CD 서버](#여러-argo-cd-서버)를, 토큰이나 Argo CD 계정으로 로그인하는 방법은 [인증 방식](#인증-방식)을 참고하세요.

### 3. MCP 서버 등록

MCP 서버가 위 파일을 읽으므로 `env`는 필요 없습니다.

**Claude Code** — user 스코프로 등록하면 모든 프로젝트에서 쓸 수 있습니다 (`~/.claude.json`에 저장).

```bash
claude mcp add argocd -s user -- node /path/to/argocd-mcp/dist/cli.js
```

**다른 MCP 클라이언트** (Claude Desktop 등) — 클라이언트의 MCP 설정에 아래를 추가합니다.

```json
{
  "mcpServers": {
    "argocd": {
      "command": "node",
      "args": ["/path/to/argocd-mcp/dist/cli.js"]
    }
  }
}
```

클라이언트를 재시작하면(Claude Code는 새 세션 시작) MCP 도구가 활성화됩니다. `self_test`를 부르면 연결과 로그인을 한 번에 확인할 수 있습니다.

### 여러 Argo CD 서버

서버를 원하는 만큼 등록하고 대화 중에 전환하며 쓸 수 있습니다.

```json
{
  "default": "dev",
  "instances": [
    { "name": "dev", "url": "https://argocd-dev.example.com" },
    { "name": "prod", "url": "https://argocd.example.com", "token": "eyXxx..." },
    { "name": "local", "url": "http://localhost:8080", "username": "bot", "password": "your-password" }
  ],
  "aliases": {
    "쇼핑몰": "storefront",
    "shop.example.com": "storefront"
  }
}
```

- **서버별 필드**: `url`(필수), 선택 `name`, 인증 정보(`token` 또는 `username` + `password`), [`changes`](#변경-허용). 그 밖의 필드가 있으면 오류를 냅니다.
- **이름은 자유롭게** 붙이며 대소문자를 구분하지 않습니다. `name`을 생략하면 URL의 hostname을 씁니다. 이름은 중복될 수 없습니다.
- **주소**는 `https://`만 받습니다. `http://`는 `localhost`(포트 포워딩)에만 쓸 수 있습니다. `https://example.com/argocd` 같은 하위 경로도 됩니다.
- **기본 서버**: `default`로 지정한 서버, 없으면 첫 번째 항목. 감싸는 객체 없이 서버 배열만 써도 됩니다.
- **전환**: `use_instance name="prod"`로 세션의 활성 서버를 바꿉니다. 도구에 `instance: "prod"`를 넘기면 그 호출만 해당 서버로 갑니다. 결과 첫 줄의 `[instance: <이름>]`으로 어느 서버의 답인지 알 수 있습니다.
- **별칭(`aliases`)**: 부르는 이름이나 도메인을 앱 이름에 연결합니다. 모든 서버에 적용됩니다. [대부분의 도메인](#조회-동작-방식)은 별칭 없이도 `search_apps`가 찾습니다.
- **핫 리로드**: 파일을 고치면 다음 호출부터 반영됩니다. 변경할 수 있는 앱을 늘린 경우에만 다시 시작해야 합니다. 고친 파일이 잘못되었으면 이전 설정을 그대로 쓰고 결과에 경고를 붙입니다.
- 파일에 인증 정보가 평문으로 저장됩니다. `token`이나 `password`를 적었다면 `chmod 600 ~/.argocd-mcp/instances.json`으로 권한을 제한하세요 (다른 사용자가 읽을 수 있으면 서버가 경고합니다).

### 변경 허용

서버 항목에 `changes`를 적고 클라이언트를 다시 시작합니다. `changes`가 없는 서버에서는 조회만 됩니다.

```json
{
  "name": "dev",
  "url": "https://argocd-dev.example.com",
  "changes": { "apps": ["storefront"], "projects": ["playground"] }
}
```

- `apps`에는 앱 이름을 적습니다. `projects`에는 Argo CD 프로젝트 이름을 적고, 그 프로젝트의 모든 앱이 허용됩니다. 둘 중 하나만 적어도 됩니다.
- 이름은 정확히 적습니다. `*`와 별칭은 쓸 수 없습니다.
- 더 허용한 것은 다시 시작한 뒤에 적용됩니다. 에이전트가 파일을 고쳐 스스로 허용하는 것을 막기 위해서입니다. 허용을 줄이면 다음 호출부터 적용됩니다.
- 여기서 허용해도 로그인한 계정에 권한이 없으면 Argo CD가 거부합니다.

### 인증 방식

서버마다 아래 순서로 확인해, 서버 항목에 먼저 있는 방식을 씁니다. 어느 방식이든 토큰은 `Authorization: Bearer <토큰>`으로 Argo CD에 보냅니다.

| 순서 | 필드 | 방식 | 토큰이 거절되면 |
|------|------|------|----------------|
| 1 | `token` | API key, 프로젝트 토큰 등을 그대로 사용 | 토큰을 바꾸라고 안내합니다 |
| 2 | `username` + `password` | Argo CD 안에 만든 계정으로 로그인. 토큰은 메모리에만 둡니다 | 다시 로그인합니다 |
| 3 | (없음) | 브라우저로 SSO 로그인 | 자동으로 갱신합니다. 서버가 갱신을 거부하면 로그인 화면을 엽니다 |

**SSO**

- `argocd login --sso`와 같은 클라이언트와 콜백 주소(`http://localhost:8085/auth/callback`)를 씁니다. 그래서 로그인하는 동안 8085 포트가 비어 있어야 합니다.
- Argo CD에 내장된 Dex를 쓰는 서버만 지원합니다. 외부 OIDC에 직접 연결한 서버에서는 `token`을 쓰세요.
- 도구 호출은 로그인을 최대 2분 기다립니다. 로그인 화면은 5분 동안 유효하므로, 그 안에 로그인한 뒤 다시 부르면 됩니다.
- 끝내지 않은 로그인 화면은 저절로 다시 열리지 않습니다. `login`을 부르면 다시 열립니다. 계정을 바꾸려면 `login force=true`를 씁니다.
- 세션은 여러 MCP 프로세스가 함께 씁니다. Dex는 사용자와 클라이언트마다 갱신 토큰을 하나만 둡니다. 그래서 다른 곳에서 `argocd login --sso`를 하면 여기의 자동 갱신이 끊기고, 세션이 끝날 때 로그인 화면이 다시 열립니다.

**ID·비밀번호**

- LDAP·SSO 계정으로는 로그인할 수 없습니다. 이 계정은 필드를 비우고 브라우저로 로그인하세요.
- 비밀번호가 틀리면 파일의 값을 고치거나 MCP 서버를 다시 시작할 때까지 다시 시도하지 않습니다. Argo CD가 연속으로 실패한 계정을 몇 분 동안 막기 때문입니다.

### 환경 변수

모두 선택입니다. `claude mcp add`의 `-e 이름=값` 옵션이나 MCP 설정의 `env`로 넘깁니다.

| 변수 | 설명 |
|------|------|
| `ARGOCD_INSTANCES_FILE` | 서버 목록 파일 경로. 기본값 `~/.argocd-mcp/instances.json`. `~/`로 시작하면 홈 디렉토리로 확장합니다. |
| `ARGOCD_MCP_LOG` | 로그 레벨: `debug`, `info`(기본), `warn`, `error`, `silent`. MCP stdio 채널을 보호하기 위해 로그는 stderr로만 보냅니다. |
| `ARGOCD_MCP_AUDIT_LOG` | 감사 로그 파일 경로. 기본값 `~/.argocd-mcp/audit.log`. `off`로 설정하면 비활성화. 각 줄은 시각·도구·서버·인자·소요 시간·상태(실패 시 오류 메시지의 첫 줄 포함)를 담은 JSON. 변경은 보내기 직전에도 기록합니다(`"status":"sent"`). |
| `NODE_EXTRA_CA_CERTS` | 사설 인증서를 쓰는 서버의 CA 파일 경로. Node.js가 제공하는 변수입니다. |

## 도구

### 조회

`list_instances`와 `use_instance`를 제외한 모든 조회 도구는 선택 인자 `instance`를 받아, 그 호출만 등록된 다른 서버로 보낼 수 있습니다.

| 도구 | 설명 |
|------|------|
| `list_instances` | 등록된 서버 목록. 활성 서버, 인증 방식, 로그인한 사용자와 남은 시간, 변경할 수 있는 앱 표시. 인증 값은 출력하지 않음 |
| `use_instance` | 세션의 활성 서버 전환 |
| `login` | 로그인 또는 계정 전환. 다른 도구는 필요할 때 스스로 로그인함 |
| `self_test` | 진단 도구 — 연결, 서버 버전, 로그인한 사용자, 남은 시간, 볼 수 있는 앱 수, 변경할 수 있는 앱. `app`을 주면 그 앱의 조회·로그·sync 권한도 확인 |
| `search_apps` | 이름, 별칭, 이미지, 주소, 프로젝트, 네임스페이스, Git 경로로 앱 검색. 프로젝트와 상태로 거르기 |
| `get_app` | 앱 하나의 상태. 배포된 버전, 이미지, 주소, auto-sync 여부, 마지막 작업, 경고 |
| `get_app_diff` | sync하면 바뀌는 내용. 클러스터와 Git의 차이를 필드별로 표시(현재 값 → Git의 값) |
| `get_app_history` | 배포 이력. 이력 번호, 커밋, 작성자, 배포한 사람(Argo CD가 기록한 경우) |
| `list_resources` | 파드, ReplicaSet, hook을 포함한 앱의 리소스와 상태. 종류·이름·상태로 거르기 |
| `get_resource` | 리소스 하나의 현재 manifest |
| `get_rollout` | Argo Rollouts 진행 상태. promote를 기다리는지, 언제부터인지, Canary 단계, 서비스 중인 버전과 새 버전의 이미지, 아직 파드가 남아 있는 이전 버전 |
| `get_events` | 리소스의 Kubernetes 이벤트. `kind`와 `name`이 없으면 Application 자체의 이벤트만 나옴 |
| `get_logs` | 여러 파드의 로그를 시간순으로 합쳐 표시. 기간, 줄 수, 검색어, 컨테이너, 재시작 전 컨테이너 지정 |
| `wait_for_app` | 앱이 정상, 실패, promote 대기 중 하나가 될 때까지 기다린 뒤 결과를 표시. 기본 50초, 최대 600초(`timeout`) |

### 변경

[허용한 앱](#변경-허용)이 있을 때만 목록에 나옵니다. `instance`와 `app`은 필수이고, 변경할 때마다 [두 번 호출](#변경-동작-방식)합니다.

| 도구 | 설명 |
|------|------|
| `sync_app` | Git의 최신 커밋을 배포(sync). `prune: true`면 Git에서 없어진 리소스도 삭제 |
| `promote_rollout` | promote를 기다리는 Rollout을 진행. 단계가 남은 Canary는 다음 멈춤까지(`to: "next"`) 또는 끝까지(`to: "full"`) 지정 |
| `rollback_app` | `get_app_history`의 이력 번호(`id`)로 이전 버전을 다시 배포 |
| `abort_rollout` | 진행 중인 Rollout 업데이트를 중단. 모든 사용자가 이전 버전을 씀 |
| `retry_rollout` | 중단한 Rollout 업데이트를 처음부터 다시 시작 |
| `terminate_sync` | 실행 중인 sync나 롤백을 중단. 이미 적용한 것은 남음 |

## 사용 예시

MCP 클라이언트가 오케스트레이션하는 전형적인 자연어 흐름:

1. 사용자: "shop.example.com 배포 상태 알려줘." → `search_apps`가 주소로 앱을 찾고 `get_app`이 상태를 보여 줍니다.
2. 사용자: "sync하면 뭐가 바뀌어?" → `get_app_diff`가 바뀌는 필드와 새로 생기는 리소스를 보여 줍니다.
3. 사용자: "배포해줘." → `sync_app`이 바뀌는 커밋, 이미지, 필드를 확인한 뒤 배포하고 결과를 알려 줍니다. 새 버전이 promote를 기다리면 그 사실도 알려 줍니다.
4. 사용자: "새 버전에 에러 있어?" → `get_rollout`이 새 버전의 해시를 보여 주고, `get_logs`가 `pod: "<해시>"`와 `filter: "error"`로 그 파드에서만 찾습니다.
5. 사용자: "promote 해줘." → `promote_rollout`이 서비스 중인 버전과 새 버전을 비교한 뒤 진행합니다.
6. 사용자: "이전 버전으로 돌려줘." → `get_app_history`로 이력 번호를 찾습니다. `rollback_app`이 지금 버전과의 차이를 확인한 뒤 되돌립니다.
7. 사용자: "운영도 같은 버전이야?" → `get_app`을 `instance: "prod"`로 한 번 더 호출해 비교합니다.

앱 이름에 오탈자가 있으면 비슷한 이름을 제안합니다. Argo CD는 없는 앱에도 권한 오류(403)를 주기 때문에, 볼 수 있는 앱 목록과 비교해 오탈자인지 권한이 없는 것인지 구분합니다.

## 변경 동작 방식

변경 도구는 모두 두 번 호출합니다.

1. 첫 호출은 아무것도 바꾸지 않습니다. 무엇이 어떻게 바뀌는지 보여 주는 미리보기와 확인 코드를 돌려줍니다.
2. 미리보기가 요청과 맞으면 에이전트가 `confirm: "<코드>"`를 더해 다시 호출합니다. 요청이 곧 승인이므로 다시 묻지 말라고 에이전트에게 안내합니다. 경고, 다른 버전, 삭제처럼 예상하지 못했을 내용이 있을 때만 먼저 묻게 합니다.
3. 그 사이에 바뀌는 내용이 달라졌으면 실행하지 않고 새 미리보기를 돌려줍니다.
4. 실행한 뒤 최대 50초 기다려 앱이 정상인지, 실패했는지, promote를 기다리는지 알립니다. 더 걸리면 `wait_for_app`으로 이어서 기다립니다.

알아 둘 점:

- **sync에 promote는 포함되지 않습니다.** 배포만 요청하면 새 버전이 promote를 기다리는 상태에서 멈추도록 에이전트에게 안내합니다. "배포하고 promote까지 해줘"처럼 함께 요청하면 이어서 진행합니다.
- **커밋**: `sync_app`의 미리보기는 새 커밋을 먼저 확인하고, 두 번째 호출은 미리보기의 커밋을 그대로 배포합니다. auto-sync 앱의 미리보기는 Argo CD가 마지막으로 비교한 결과를 보여 줍니다. 이 앱은 Argo CD가 커밋 지정을 거부하므로 실행 시점의 최신 커밋이 배포되고, 미리보기와 다르면 결과에 알립니다.
- **사용자에게 나가는 시점**: Rollout은 새 버전이 전체 사용자에게 바로 나가는지, promote 뒤에 나가는지, Canary 단계를 거치는지 미리보기에 표시합니다. BlueGreen에서 파드가 아직 남아 있는 버전으로 되돌리거나 방금 중단한 업데이트를 다시 시작하면, promote 없이 바로 전환될 수 있습니다. `workloadRef`를 쓰는 Rollout은 이 시점을 표시하지 않습니다.
- **롤백**: Git은 그대로라서 다음 sync가 최신 커밋을 다시 배포합니다. hook을 실행하지 않고, 리소스를 지우지 않습니다. auto-sync 앱은 Argo CD가 롤백을 거부하므로 Git에서 커밋을 되돌려야 합니다.
- **실행할 수 없는 경우**: sync 권한이 없거나, sync window로 막혔거나, 다른 작업이 실행 중이면 미리보기 대신 이유를 알립니다. promote 같은 Rollout 작업은 권한을 미리 확인할 수 없습니다. 권한이 없으면 실행할 때 Argo CD가 거부합니다.
- **응답을 받지 못한 경우**: 요청을 다시 보내지 않습니다. 앱의 상태를 읽어 실행됐는지 확인하고, 확인하지 못하면 알 수 없다고 알립니다.

## 조회 동작 방식

- **주소로 찾기**(`search_apps`): `https://shop.example.com/cart` 같은 전체 주소나 도메인을 넘깁니다. 경로는 보지 않습니다. Ingress, LoadBalancer, Istio `VirtualService`의 도메인과 `link.argocd.argoproj.io/...` 주석에 적은 주소를 찾습니다. 다른 방식으로 연결한 도메인은 별칭으로 등록하세요.
- **변경점**(`get_app_diff`): Argo CD 웹 화면과 같은 값을 보여 줍니다. Argo CD가 마지막으로 비교한 결과이고, 그 시각과 커밋을 함께 표시합니다.
- **Rollout**(`get_rollout`): BlueGreen과 Canary를 지원합니다. 멈춘 이유와 시각을 보여 줍니다. 정해진 시간이 지나 자동으로 진행되는 경우에는 그 시각도 보여 줍니다.
- **로그**(`get_logs`): 최신 파드부터 최대 20개를 읽고, 합친 결과의 마지막 200줄(최대 2,000줄)을 보여 줍니다. 검색어를 주면 최근 1시간 전체에서 찾습니다. 기간은 `since`로 바꿉니다. 검색어 앞에 `!`를 붙이면 검색어가 없는 줄을 찾습니다. 파드에 컨테이너가 여러 개면 사이드카가 아닌 앱 컨테이너를 고르고, 무엇을 골랐는지 표시합니다. 다른 컨테이너는 `container`로 지정합니다.

## 저장하는 파일

| 위치 | 내용 |
|------|------|
| `~/.argocd-mcp/instances.json` | 직접 만드는 서버 목록 |
| `~/.argocd-mcp/sessions/` | SSO 세션. 본인만 읽을 수 있게 저장합니다. 폴더를 지우면 다음 호출에서 다시 로그인합니다 |
| `~/.argocd-mcp/audit.log` | 감사 로그. 변경은 보낸 내용도 남깁니다 |

이 폴더에는 로그인 정보가 들어 있습니다. Claude Code가 파일 도구로 읽지 못하게 하려면 `~/.claude/settings.json`에 아래 규칙을 추가하세요. 모든 셸 명령까지 막지는 않습니다.

```json
{
  "permissions": {
    "deny": ["Read(~/.argocd-mcp/**)"]
  }
}
```

## 안전장치 및 제약

- **허용한 앱만 변경**: 허용한 앱을 위의 변경 도구 6개로만 바꿀 수 있습니다. 앱 생성·수정·삭제, 리소스 수정·삭제, 파드 재시작·접속, 일부 리소스만 sync, force, replace는 지원하지 않습니다.
- **승인 창 없음**: 이 MCP 서버는 승인을 따로 받지 않습니다. 확인 코드는 에이전트가 넣습니다. 변경마다 직접 승인하려면 MCP 클라이언트에서 변경 도구를 자동으로 허용하지 마세요.
- **RBAC를 대신하지 않음**: 허용 목록은 이 MCP 서버의 도구에만 적용됩니다. 에이전트가 셸에서 `argocd` CLI나 저장된 세션을 직접 쓰는 것은 막지 못합니다. 꼭 막아야 하는 변경은 Argo CD의 권한(RBAC)으로 막으세요.
- **조회는 아무것도 바꾸지 않음**: 조회 도구는 로그인을 제외하면 Argo CD에 `GET` 요청만 보냅니다. 새로고침(refresh)도 요청하지 않습니다. auto-sync 앱은 새로고침만으로 배포가 시작될 수 있기 때문입니다. `sync_app`의 미리보기는 새로고침을 요청하지만, auto-sync가 꺼진 앱에만 합니다. Argo CD의 캐시에 앱 정보가 없으면 웹 화면에서 앱을 열 때처럼 Argo CD가 스스로 그 앱을 다시 비교합니다.
- **토큰은 등록한 주소에만**: SSO 갱신 토큰은 그 서버가 알려 준 SSO 주소에만 보냅니다. 리다이렉트를 따라가지 않고, 옮겨 간 주소를 알려 줍니다.
- **시크릿 로그 금지**: 인증 값은 도구 결과, 로그, 감사 로그에 남기지 않습니다.
- **앱의 비밀 값**: Secret 값은 Argo CD가 가리고, `get_app`은 Helm values를 보여 주지 않습니다. 그러나 환경변수에 직접 적은 값과 로그 내용은 `get_resource`, `get_app_diff`, `get_logs`에 그대로 나옵니다.
- **긴 결과**는 40,000자에서 자르고 범위를 좁히는 방법을 안내합니다.
- **지원 버전**: Argo CD v3.0과 v3.4의 API 정의에 맞춰 만들었습니다. SSO 로그인은 v3.0에서, 조회 도구는 v3.0과 v3.8에서 확인했습니다. 변경 도구는 로컬에 설치한 v3.0과 v3.4에서 Argo Rollouts v1.8로 확인했습니다.
- **다른 네임스페이스의 앱**(apps in any namespace)은 지원하지 않습니다. Argo CD가 설치된 네임스페이스 밖의 Application은 `search_apps` 목록에 나오지만, 다른 도구는 지원하지 않는다고 알려 줍니다.

## 개발

```bash
npm run build
npm run lint
npm test
```

테스트는 가짜 Argo CD 서버와 임시 홈 디렉토리를 씁니다. 실제 서버나 브라우저는 쓰지 않습니다. 로그인 테스트가 8085 포트를 쓰므로 그 포트가 비어 있어야 합니다.

## 라이선스

[MIT](./LICENSE)
