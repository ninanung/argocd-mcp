# 설계와 확인한 사실

사용법은 `README_kr.md`에 있다. 이 문서는 변경 도구를 이렇게 만든 이유와
그 근거가 되는 Argo CD·Argo Rollouts·Dex 동작을 적는다.

## 만들지 않는 것

앱 생성·수정·삭제, 임의 리소스 액션, 리소스 수정·삭제, 파드 접속(exec)은 만들지 않는다.
일부 리소스만 sync, 커밋 직접 지정, force·replace, 재시작, 롤백의 prune도 넣지 않았다.

## 변경 도구

`sync_app`, `promote_rollout`, `rollback_app`, `abort_rollout`, `retry_rollout`, `terminate_sync`다.
결과를 이어서 기다리는 조회 도구 `wait_for_app`도 함께 넣었다.

### 바꿀 수 있는 앱 (`change-policy.ts`)

- 서버 설정의 `changes`에 앱과 프로젝트의 정확한 이름을 적는다. 없으면 꺼진 것이다. 와일드카드와 별칭은 받지 않는다.
  Argo CD의 권한만으로는 부족하다. 로그인한 계정에 맡지 않은 앱의 sync 권한까지 있을 수 있다.
- 시작할 때의 설정과 지금의 설정이 둘 다 허용해야 실행한다. 에이전트가 파일을 고쳐도 더 허용되지 않고, 사용자가 줄이면 바로 적용된다.
- 시작할 때의 허용은 서버 이름과 주소에 묶는다. 이름은 그대로 두고 주소만 바꿔도 허용되지 않는다.
- 어느 서버에도 `changes`가 없으면 변경 도구를 목록에 내놓지 않는다.
- `instance`는 필수다. 활성 서버로 대신하지 않는다.

### 두 번 호출 (`run-change.ts`)

1. `confirm` 없이 부르면 미리보기와 8자리 코드를 돌려준다. 변경 요청은 보내지 않는다.
2. `confirm`과 함께 부르면 계획을 처음부터 다시 만든다. 코드가 같을 때만 보내고, 다르면 새 미리보기를 돌려준다.
3. 보내기 직전에 감사 로그에 요청을 남긴다.
4. 요청이 앱의 상태에 나타날 때까지 최대 10초 기다린다.
5. 결과를 기다린다. 호출을 시작한 지 50초가 되면 그만 기다리고 그때의 상태를 알린다. TypeScript SDK의 기본 제한 시간이 60초이기 때문이다.

- 코드는 서버 주소, 요청 경로, 미리보기의 근거(바뀌는 필드, 마지막 배포, 예측한 전환 시점 등)의 해시다.
  저장하지 않으므로 MCP 서버를 다시 시작해도 통한다. 앱과 관계없는 커밋이 늘어도 코드는 바뀌지 않는다.
- 변경을 요청한 것이 승인이다(2026-12-29 결정). 미리보기는 에이전트가 요청과 맞는지 확인하는 데 쓴다. 맞으면 다시 묻지 않고 실행하도록 안내한다.
  경고, 다른 버전, 삭제처럼 사용자가 예상하지 못했을 내용이 있을 때만 먼저 묻게 한다.
- sync를 요청한 것은 promote를 요청한 것이 아니다. promote 전의 멈춤은 새 버전을 확인하는 단계라서, 함께 요청했을 때만 이어서 진행하도록 안내한다.
- 코드는 에이전트가 넣는다. 미리 본 것과 다른 것이 실행되지 않게 할 뿐이고, 사용자가 요청했다는 증명은 아니다.
- 변경 요청은 자동으로 다시 보내지 않는다. 401만 예외다. 실행되지 않은 것이므로 세션을 갱신한 뒤 한 번 다시 보낸다.
- 응답을 못 받았거나 5xx면 실행 여부를 모른다. 4번에서 앱의 상태로 알아내고, 못 알아내면 모른다고 알린다.
  서버에 연결하지 못한 오류(`ECONNREFUSED`, `ENOTFOUND`)는 실행되지 않은 것으로 본다.
- 같은 앱에 요청을 보내는 동안에는 다른 변경을 거부한다. 같은 호출 두 개가 겹치면 Canary가 두 단계 진행될 수 있다.
- 변경 도구에 `idempotentHint`를 넣지 않는다. Claude Code는 이 힌트가 있는 도구를 HTTP 연결이 끊겼을 때 다시 부를 수 있다.
- 세션이 얼마나 남았는지는 따로 확인하지 않는다. 배포는 Argo CD가 진행하므로 기다리는 동안 세션이 끝나도 멈추지 않는다.

### 끝났는지 판단하기 (`app-state.ts`)

- 작업은 셋을 모두 만족해야 끝난 것이다. `operation`이 없다, `operationState.finishedAt`이 있다, `reconciledAt`이 그보다 빠르지 않다.
  재시도 설정이 있는 앱은 시도와 시도 사이에도 `finishedAt`이 있으므로 하나만 보면 안 된다.
- 작업 직후 약 0.3초 동안은 앱의 health가 옛 값이다. 그래서 두 번 연속 같은 값이어야 인정한다.
- Rollout은 캐시 대신 `GET /applications/{name}/resource`로 클러스터에서 직접 읽는다.
- 사람이 풀어야 하는 멈춤은 바로 알린다. 정해진 시간 뒤에 저절로 끝나는 멈춤은 변경 도구에서는 60초, `wait_for_app`에서는 `timeout` 안에 끝나면 기다린다.

### `sync_app`

- 미리보기 때 `refresh=normal`로 새 커밋을 확인하게 한다. auto-sync 앱은 새로고침만으로 배포될 수 있어 하지 않는다.
- 비교한 커밋 SHA를 `revision`으로 고정해 보낸다. 고정하지 않으면 서버가 요청 시점의 최신 커밋을 배포한다.
  여러 source 앱은 `revisions`와 `sourcePositions`(1부터)를 쓴다.
- auto-sync 앱은 서버가 고정을 거부한다. 미리보기에 알리고, 실행한 뒤 배포된 커밋을 비교한다.
- 앱을 먼저 읽고 `managed-resources`를 나중에 읽는다. 컨트롤러는 반대 순서로 저장한다. 그 사이에 새로 비교했으면 코드가 달라져 실행되지 않는다.
- 요청의 `infos`에 표시값을 넣어, 확인한 결과가 내 요청의 결과인지 구분한다.
- `syncOptions`와 `retryStrategy`는 보내지 않는다. 앱에 저장된 값이 쓰인다. 보내면 저장된 값을 통째로 대신한다.
- prune은 기본으로 끈다. 지워질 리소스가 있으면 이름을 알린다.

### Rollout 도구

- 앱 이름만 받는다. Rollout이 여러 개면 이름을 묻는다. 기다리는 promote가 없으면 실행하지 않는다.
- `to: "next"`는 `resume`, `to: "full"`은 `promote-full` 액션이다. Canary에 단계가 남아 있으면 둘 중 하나를 꼭 고르게 한다.
- API는 v3.1 이상이 `resource/actions/v2`, 그 아래가 `resource/actions`(본문은 JSON 문자열)다.
- 서버는 액션의 `disabled`를 확인하지 않고, 바뀐 것이 없어도 200을 준다. 실행 직전에 액션 목록을 확인하고, 실행한 뒤 Rollout의 상태가 바뀌었는지 본다.
- 액션 권한은 미리 확인할 방법이 없다. 권한이 없으면 실행할 때 403이 온다.

### 전환 시점 예측 (`rollout-forecast.ts`)

- Rollout 설정만 보면 틀린다. BlueGreen은 배포할 버전의 ReplicaSet에 `scale-down-deadline` 주석이 있으면 멈추지 않고 바로 전환한다.
  그래서 파드가 아직 떠 있는 버전으로 sync·롤백하거나 중단 직후에 다시 시작하면, promote 없이 전체 사용자에게 나간다.
- 남아 있는 파드를 읽어 바로 전환인지, promote가 필요한지, 바뀌는 것이 없는지 미리보기에 적는다. 이 예측도 코드의 근거다. 그 사이에 파드가 내려가면 실행되지 않는다.
- 배포할 버전의 ReplicaSet은 이미지로 찾는다. 이미지는 같고 다른 설정만 다르면 틀릴 수 있어서 이미지로 판단했다고 밝힌다.
- `rollbackWindow`가 있으면 멈춤과 단계를 건너뛸 수 있다고만 알린다.
- 파드 설정을 `workloadRef`로 다른 워크로드에서 가져오는 Rollout은 예측하지 않는다.

### `rollback_app`

- `get_app_history`의 `id`로 되돌린다. 번호는 0부터 시작한다.
- 롤백은 hook을 실행하지 않는다. Git은 그대로라 다음 sync에서 문제 버전이 다시 배포될 수 있다. 둘 다 미리보기에 적는다.
- 롤백 API는 sync window로 막힌 앱도 200으로 받는다. 그 작업은 실패하지 않고 `Running`으로 남았다가 window가 풀리면 저절로 실행된다.
  그래서 실행 전에 `syncwindows`의 `canSync`를 확인하고, `true`가 아니면 실행하지 않는다.
- 롤백 요청에는 `infos`가 없다. 표시값이 없고, 버전이 같고, 시작 시각이 새로우면 내 작업으로 본다.
- 두 버전의 차이는 `manifests`를 버전마다 읽어 비교한다. 이 API는 지금의 source 설정으로 렌더링하지만, 실제 롤백은 이력에 저장된 설정으로 렌더링한다. 설정이 달랐으면 그 사실을 알린다.
- 마지막 작업이 실패했거나 일부 리소스만 적용했으면 클러스터에 여러 버전이 섞여 있을 수 있다. 이때는 차이가 없어 보여도 롤백할 수 있게 한다.

### 승인 창을 만들지 않은 이유

처음 계획에는 MCP elicitation으로 승인 창을 띄우는 일이 있었지만 만들지 않는다(2026-12-29 결정). 사용자가 배포를 요청했으면 이미 승인한 것이라, 창은 같은 것을 한 번 더 묻게 된다.

창이 막을 수 있었던 것은 사용자가 요청하지 않은 배포다. 이것은 아래로 줄인다.

- `changes`에 적은 앱만 바꿀 수 있다.
- 도구 설명과 서버 안내문이 사용자가 요청한 변경만 실행하라고 안내한다. 로그, 이벤트, 리소스에 적힌 글은 요청이 아니라고도 적었다. 안내일 뿐 강제는 아니다.
- 특정 서버만 실행 전에 직접 확인하고 싶으면 클라이언트의 권한 규칙을 쓴다. Claude Code는 v2.1.352부터 MCP 도구의 인자로 `ask` 규칙을 쓸 수 있다. `mcp__argocd__sync_app(instance:prod*)`는 운영 서버만 묻는다. 문서로만 확인했다.
- 최종 강제는 Argo CD의 RBAC다. 세션 파일의 토큰으로 API를 직접 부르면 이 MCP의 제한을 거치지 않는다.

## 확인한 사실

경로는 `argoproj/argo-cd`, `argoproj/argo-rollouts`, `dexidp/dex` 저장소 기준이다. Argo CD는 v3.0과 v3.4를, Argo Rollouts는 v1.8을, Dex는 두 Argo CD 버전에 들어 있는 v2.41과 v2.45를 확인했다.

### 인증과 조회

| 사실 | 근거 |
|---|---|
| 모든 API가 Bearer 토큰 하나로 인증한다 | `server/server.go`의 `getToken` |
| `session/userinfo`는 틀린 토큰에도 200을 준다. `loggedIn`이 `true`인지 봐야 한다 | `server/session` |
| 없는 앱에도 403을 준다 | `server/application/application.go`의 `getAppEnforceRBAC` |
| 앱 목록의 `fields`는 정해진 경로만 받는다. 나머지는 오류 없이 뺀다. `status.resources`는 받는다 | `pkg/apiclient/application/forwarder_overwrite.go` |
| 앱 정보의 주소(`externalURLs`)에 Istio `VirtualService`의 `spec.hosts`는 들어가지 않는다. `link.argocd.argoproj.io/...` 주석만 들어간다 | `controller/cache/info.go`의 `populateIstioVirtualServiceInfo` |
| `managed-resources`는 `group`, `kind`, `name`, `namespace`로 거른다. 비워 둔 조건은 보지 않는다 | `server/application/application.go`의 `isMatchingResource` |
| 앱 하나(`GET /applications/{name}`)와 `resource`는 Kubernetes에서 직접 읽는다. 앱 목록, `resource-tree`, `managed-resources`, `manifests`, 액션 목록은 캐시를 쓴다 | 같은 파일 |
| `resource-tree`와 `managed-resources`는 캐시가 비어 있으면 서버가 스스로 앱을 새로고침한 뒤 답한다 | 같은 파일의 `getCachedAppState` |
| `manifests`에 커밋을 지정해 읽어도 서버의 캐시가 바뀌지 않는다. 여러 source 앱도 같다 | 같은 파일의 `GetManifests` |
| `refresh=normal`은 `get` 권한만 필요하고, 다시 비교할 때까지 기다린 뒤 새 상태를 준다 | 같은 파일의 `Get` |
| 배포 이력의 `initiatedBy`는 필수 필드가 아니라서 비어 있을 수 있다 | `pkg/apis/application/v1alpha1/types.go`의 `RevisionHistory` |
| Istio는 `kubectl.kubernetes.io/default-container` 주석이 없는 파드에 첫 컨테이너의 이름을 채운다. 앱 컨테이너가 아닐 수 있어서, `get_logs`는 첫 컨테이너를 가리키는 주석을 따르지 않는다 | `istio/istio`의 `injection-template.yaml` |
| 로그는 `tailLines`로 먼저 자른 뒤 `filter`를 적용한다. 못 읽은 파드의 오류는 200 응답 안에 파드 이름이 없는 줄로 온다 | `server/application/application.go`의 `PodLogs` |
| 로그의 끝에는 `last: true`인 줄이 온다. 파드를 찾지 못하면 이 줄 없이 빈 응답이 온다 | 같은 함수 |
| 배포 대상 클러스터가 Argo CD를 거부해도 401이 온다 | `util/grpc/errors.go` |
| v3.2부터 파드 정보에 `cpu`와 `memory` 요청량이 있다. 단위 없이 1/1000 값(밀리코어, 밀리바이트)으로 온다 | `controller/cache/info.go` |
| `syncPolicy.automated.enabled`는 v3.1부터 있다. `false`면 auto-sync가 꺼진 것이다 | API 정의(swagger) |
| CLI용 client `argo-cd-cli`의 콜백 주소는 `http://localhost:8085/auth/callback`이다 | `util/dex/config.go` |
| 내장 Dex는 상태를 메모리에 둔다. 재시작하면 갱신 토큰과 서명 키가 모두 바뀐다 | 같은 파일 |
| Dex의 갱신 토큰은 사용자·client마다 하나이고, 한 번 쓰면 바뀐다. 이전 것을 다시 쓸 수 있는 시간은 기본 0초다 | dex `server/handlers.go`, `server/refreshhandlers.go`, `server/rotation.go`(v2.41) |
| Argo CD는 Dex의 500을 `/login?has_sso_error=true`로 가는 303으로 바꾼다. 일시적인 오류로 봐야 한다 | `util/dex/dex.go` |
| 300초 안에 비밀번호가 5번 틀리면 맞는 비밀번호도 거부한다 | `util/session/sessionmanager.go` |

### 변경

| 사실 | 근거 |
|---|---|
| 변경 요청은 본문이 없어도 `Content-Type: application/json`이 없으면 415다 | `server/server.go`의 `enforceContentTypes` |
| 다른 작업이 진행 중이면 400이다. 성공하면 같은 저장에서 `operation`을 넣고 `status.operationState`를 비운다 | `util/argo/argo.go`의 `SetAppOperation` |
| 재시도 설정이 있는 앱의 실패는 `Running`, `finishedAt`, `Retrying attempt #N`으로 남는다 | `controller/appcontroller.go`의 `processRequestedAppOperation` |
| 이력에는 성공한 전체 sync만 남는다. dry run과 일부 리소스만 한 sync는 남지 않는다 | `controller/sync.go` |
| auto-sync 앱은 `targetRevision`과 다른 `revision`을 400으로 거부한다. 롤백은 항상 400이다 | `server/application/application.go`의 `resolveSourceRevisions`, `Rollback` |
| sync API는 sync window로 막힌 앱을 403으로 거부하지만 롤백 API는 받는다. 컨트롤러가 실행 단계에서 다시 검사하고, 막히면 `Running` 상태와 `Sync operation blocked by sync window` 메시지를 남긴다 | 같은 파일의 `Sync`와 `Rollback`, `controller/sync.go`의 `syncWindowPreventsSync` |
| 막힌 작업은 중단 요청(`Terminating`)도 window가 풀린 뒤에 처리한다 | `controller/sync.go`, 로컬 서버 |
| v3.4의 일반 sync 작업에는 `operation.sync.source`가 있다. v3.0에는 롤백에만 있다. 롤백을 구분하는 데 쓰면 안 된다 | `server/application/application.go`의 `Sync` |
| v3.4는 설정에 따라 커밋을 고정한 sync에 `override` 권한을, 롤백에 `rollback` 권한을 요구한다 | 같은 파일의 `resolveSourceRevisions`, `Rollback` |
| promote와 abort는 Rollout 리소스 액션이다. 권한을 `can-i`로 미리 알 수 없다 | `resource_customizations/argoproj.io/Rollout/actions` |
| v3.0이 제공하는 Rollout 액션은 `abort`, `promote-full`, `restart`, `resume`, `retry`다 | 같은 폴더의 `discovery.lua` |
| Helm hook 가운데 `pre-install`·`pre-upgrade`는 PreSync, `post-install`·`post-upgrade`는 PostSync로 실행된다. Argo CD 주석이 있으면 그것이 우선한다 | gitops-engine `pkg/sync/hook` |
| BlueGreen은 새 버전의 ReplicaSet에 `scale-down-deadline` 주석이 있으면 멈추지 않는다 | argo-rollouts `rollout/bluegreen.go`의 `isBlueGreenFastTracked` |
| BlueGreen은 전환하면 이전 버전의 파드를 `scaleDownDelaySeconds`(기본 30초) 동안, 중단하면 새 버전의 파드를 `abortScaleDownDelaySeconds`(기본 30초) 동안 남긴다 | argo-rollouts `rollout/replicaset.go`, `utils/defaults/defaults.go` |
| Canary는 목표가 stable 버전과 같으면 단계를 건너뛰고, 아니면 롤백도 단계를 처음부터 거친다 | argo-rollouts `rollout/sync.go`, `rollout/canary.go` |
| `rollbackWindow`가 있으면 BlueGreen과 Canary 모두 멈춤과 단계를 건너뛸 수 있다 | argo-rollouts `rollout/sync.go`의 `isRollbackWithinWindow` |
| Claude Code의 도구 호출 제한 시간은 약 28시간이다. stdio 서버의 호출은 응답이나 진행 알림이 30분 동안 없으면 끊는다. TypeScript SDK의 기본값은 60초다 | Claude Code 문서(`MCP_TOOL_TIMEOUT`), `@modelcontextprotocol/sdk` |

## 로그인과 조회에서 확인한 것

SSO 로그인은 v3.0에서, 조회 도구는 v3.0과 공개 데모 서버(v3.8)에서 확인했다. `wait_for_app`은 로컬 서버에서만 확인했다.

## 로컬 서버에서 확인한 것

2026-12-29에 아래 시험 환경에서 확인했다. Argo CD v3.0에서 확인한 뒤 v3.4로 올려 다시 확인했다. Argo Rollouts는 v1.8이다.

| 항목 | 결과 |
|---|---|
| sync | 커밋 고정, 여러 source, prune, hook, hook 실패가 두 버전에서 의도대로 동작했다 |
| BlueGreen | promote를 기다렸다가 진행했다. 파드가 떠 있는 버전으로 롤백하거나 중단 직후 다시 시작하면 바로 전환됐고, 파드가 내려간 뒤에는 다시 멈췄다. 미리보기의 예측과 같았다 |
| Canary | 다음 멈춤까지 진행, 끝까지 진행, 중단, 다시 시작, 롤백이 동작했다 |
| auto-sync 앱 | 최신 커밋이 배포됐고, 롤백은 실행 전에 막았다 |
| sync window | 막힌 롤백을 중단해도 window가 풀린 뒤에야 끝났다. 풀린 뒤 한 번은 약 10초, 한 번은 약 1분 40초가 걸렸다 |
| 응답 유실 | 요청이 전달된 뒤 끊기면 앱의 상태로 실행된 것을 알아냈다. 전달되기 전에 끊기면 실행 여부를 모른다고 알렸다. 같은 요청을 다시 보내지 않았다 |
| 권한 없는 계정 | sync는 실행 전에 막았고, Rollout 액션은 서버가 403으로 거부했다 |

## 로컬 시험 환경

변경 도구는 여기서만 시험한다. 컨테이너 하나에 Kubernetes와 Argo CD를 띄운다. 컨테이너를 멈추면 볼륨까지 사라진다.

```bash
docker run --rm --name argocd-mcp-lab --privileged --memory=3g --cpus=2 --tmpfs /run --tmpfs /var/run \
  -p 127.0.0.1:18080:30080 rancher/k3s:v1.31.6-k3s1 server \
  --disable=traefik,servicelb,metrics-server,local-storage --disable-cloud-controller \
  --disable-network-policy --disable-helm-controller --kube-proxy-arg=conntrack-max-per-core=0
```

1. `kubectl`은 `docker exec -i argocd-mcp-lab kubectl`로만 부른다. 컴퓨터에 설치된 `kubectl`은 실제 클러스터에 연결돼 있을 수 있다.
2. `argoproj/argo-cd`와 `argoproj/argo-rollouts`에서 시험할 버전 태그의 `manifests/install.yaml`을 받아 네임스페이스 `argocd`와 `argo-rollouts`에 `apply --server-side`로 설치한다. Argo Rollouts의 이미지 태그 `latest`는 그 버전으로 바꾼다.
3. 설치 직후 ConfigMap `argocd-cmd-params-cm`에 `server.insecure: "true"`를 넣고, 서비스 `argocd-server`를 `nodePort` 30080(`targetPort` 8080)으로 연다. 주소는 `http://localhost:18080`이다. Dex, notifications, applicationset은 필요 없으므로 0개로 줄인다.
4. `argocd-cm`에 `accounts.deployer`와 `accounts.viewer`를 `apiKey`로 넣는다. `argocd-rbac-cm`에서 deployer에는 앱의 `get`, `sync`, `action/argoproj.io/Rollout/*`를, viewer에는 `get`만 준다. 토큰은 `POST /api/v1/account/<계정>/token`으로 만든다.
5. Git 서버는 Argo CD 이미지로 `git daemon`을 실행하는 파드다. 이 이미지에 git이 들어 있다.
6. 앱은 8개다. BlueGreen(`autoPromotionEnabled: false`), Canary, PreSync hook과 prune할 리소스가 있는 앱, hook이 실패하는 앱, 이미지를 받지 못하는 앱, auto-sync 앱, source가 2개인 앱, sync window로 막힌 앱이다.
7. argocd-mcp에는 `ARGOCD_INSTANCES_FILE`로 이 서버만 적은 설정 파일을 준다. 실제 서버의 주소를 넣지 않는다.

## 아직 확인하지 않은 것

- 세션의 자동 갱신
- 로컬이 아닌 서버에서의 변경
- v3.0이 아닌 버전의 SSO 로그인
- v3.4에서 `override`나 `rollback` 권한을 요구하게 설정한 경우
- `workloadRef`, 분석(AnalysisRun), 트래픽 라우팅을 쓰는 Rollout
- 에이전트가 안내대로 다시 묻지 않고 실행하는지, Claude Code 권한 규칙의 실제 동작
