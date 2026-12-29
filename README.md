# argocd-mcp

[![license](https://img.shields.io/github/license/ninanung/argocd-mcp.svg)](./LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg)](https://nodejs.org)

Expose Argo CD as an MCP (Model Context Protocol) server, for checking and deploying apps in natural language. Say "what would a sync change right now?", "find errors in the pods of the new version" or "deploy the shop" — without looking up app names, pod hashes or history ids by hand.

Reading works as soon as a server is registered. Syncing, promoting and rolling back are switched off by default and work only for [apps that you allow](#allowing-changes). Each change starts with a preview of what it would do.

[한국어 문서 / Korean README](./README_kr.md)

## Installation & Setup

Requires Node.js 22 or later. Checked with Argo CD v3.0 and v3.4 ([details](#safety--constraints)). The package is not on npm yet, so build it from source.

### 1. Build

```bash
git clone https://github.com/ninanung/argocd-mcp.git
cd argocd-mcp
npm install
npm run build
```

### 2. Register Argo CD servers

Create `~/.argocd-mcp/instances.json` with one or more Argo CD addresses, named however you like. One server is enough to start. Without credentials in the file, you sign in through the browser (SSO).

```json
{
  "default": "dev",
  "instances": [
    { "name": "dev", "url": "https://argocd-dev.example.com" },
    { "name": "prod", "url": "https://argocd.example.com" }
  ]
}
```

See [Multiple Argo CD servers](#multiple-argo-cd-servers) for every field and rule, and [Authentication](#authentication) for signing in with a token or an Argo CD account.

### 3. Register the MCP server

No `env` is needed — the server reads the file above.

**Claude Code** — user scope makes it available in every project (stored in `~/.claude.json`):

```bash
claude mcp add argocd -s user -- node /path/to/argocd-mcp/dist/cli.js
```

**Other MCP clients** (e.g. Claude Desktop) — add this to the client's MCP config:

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

Restart the client (or start a new Claude Code session) to activate the MCP tools. Call `self_test` to check the connection and the sign-in in one step.

### Multiple Argo CD servers

Register as many servers as you need and switch between them in conversation.

```json
{
  "default": "dev",
  "instances": [
    { "name": "dev", "url": "https://argocd-dev.example.com" },
    { "name": "prod", "url": "https://argocd.example.com", "token": "eyXxx..." },
    { "name": "local", "url": "http://localhost:8080", "username": "bot", "password": "your-password" }
  ],
  "aliases": {
    "the shop": "storefront",
    "shop.example.com": "storefront"
  }
}
```

- **Fields per server**: `url` (required), optional `name`, credentials (`token`, or `username` + `password`) and [`changes`](#allowing-changes). Any other field is reported as an error.
- **Names are free-form** and matched case-insensitively. If `name` is omitted, the URL hostname is used. Names must be unique.
- **Addresses** must start with `https://`. `http://` is accepted for `localhost` only (port forwarding). A path such as `https://example.com/argocd` works too.
- **Default**: the server named by `default`, otherwise the first entry. A plain array of servers (without the wrapper object) is also accepted.
- **Switching**: `use_instance name="prod"` changes the active server for the session; passing `instance: "prod"` to a tool targets it for that call only. The first line of a result, `[instance: <name>]`, shows which server answered.
- **Aliases** connect a nickname or a domain to an app name, on every server. `search_apps` finds [most domains](#how-reading-works) without one.
- **Hot reload**: edits to the file are picked up on the next call. Only allowing changes for more apps needs a restart. If the edited file is invalid, the previous settings stay in effect and the result carries a warning.
- The file stores credentials in plain text. If it holds a `token` or `password`, restrict it with `chmod 600 ~/.argocd-mcp/instances.json` (the server warns if other users can read it).

### Allowing Changes

Add `changes` to a server entry and restart the client. A server without `changes` can only be read.

```json
{
  "name": "dev",
  "url": "https://argocd-dev.example.com",
  "changes": { "apps": ["storefront"], "projects": ["playground"] }
}
```

- `apps` holds app names. `projects` holds names of Argo CD projects and allows all of their apps. One of the two is enough.
- Names have to be exact. `*` and aliases do not work here.
- Allowing more takes effect after a restart, so that an agent cannot edit the file and allow itself more. Allowing less takes effect on the next call.
- Argo CD still refuses a change that the signed-in account has no permission for.

### Authentication

For each server, the first of these that is present in its entry is used. In every case the token is sent to Argo CD as `Authorization: Bearer <token>`.

| Order | Fields | Method | When the token is refused |
|-------|--------|--------|---------------------------|
| 1 | `token` | An API key, project token or similar, used as it is | You are told to replace the token |
| 2 | `username` + `password` | Sign-in with an account created inside Argo CD. The token is kept in memory only | It signs in again |
| 3 | (none) | SSO sign-in in the browser | The session is renewed automatically. If the server refuses to renew it, the sign-in page opens |

**SSO**

- It uses the same client and callback address as `argocd login --sso` (`http://localhost:8085/auth/callback`), so port 8085 has to be free while you sign in.
- Only servers that use the Dex bundled with Argo CD are supported. For a server that is connected directly to an external OIDC provider, use `token`.
- A tool call waits up to 2 minutes for the sign-in. The page stays valid for 5 minutes, so you can finish within that time and repeat the call.
- A sign-in page that was left unfinished does not open again on its own. Call `login` to open it. To switch accounts, use `login force=true`.
- The session is shared by all MCP processes. Dex keeps one refresh token per user and client, so running `argocd login --sso` elsewhere stops the automatic renewal here, and the sign-in page opens again when the session ends.

**Username and password**

- LDAP and SSO accounts cannot sign in this way. For those, leave the fields out and sign in through the browser.
- A wrong password is not tried again until you correct it in the file or restart the MCP server, because Argo CD blocks an account for some minutes after repeated failures.

### Environment Variables

All of them are optional. Pass them with `-e NAME=value` of `claude mcp add`, or in `env` of the MCP config.

| Variable | Description |
|----------|-------------|
| `ARGOCD_INSTANCES_FILE` | Path of the servers file. Defaults to `~/.argocd-mcp/instances.json`. A leading `~/` is expanded to the home directory. |
| `ARGOCD_MCP_LOG` | Log level: `debug`, `info` (default), `warn`, `error`, `silent`. Logs go to stderr to avoid corrupting the MCP stdio channel. |
| `ARGOCD_MCP_AUDIT_LOG` | Audit log file path. Defaults to `~/.argocd-mcp/audit.log`. Set to `off` to disable. Each line is a JSON record with time, tool, server, args, duration and status, plus the first line of the error message on failure. A change is also recorded right before it is sent (`"status":"sent"`). |
| `NODE_EXTRA_CA_CERTS` | Path of the CA file for servers with a private certificate. Provided by Node.js. |

## Tools

### Reading

All of these except `list_instances` and `use_instance` accept an optional `instance` argument to target a registered server for that call only.

| Tool | Description |
|------|-------------|
| `list_instances` | List registered servers: which one is active, how each signs in, as whom and for how long, and which apps may be changed. Secrets are never shown |
| `use_instance` | Switch the active server for the session |
| `login` | Sign in, or switch accounts. Other tools sign in on their own when needed |
| `self_test` | Diagnostic check — connection, server version, signed-in user, remaining time, number of visible apps and which apps may be changed. With `app`, also the permission to read it, read its logs and sync it |
| `search_apps` | Find apps by name, alias, image, address, project, namespace or Git path. Filter by project and state |
| `get_app` | State of one app: deployed version, images, addresses, auto-sync, last operation and warnings |
| `get_app_diff` | What a sync would change: differences between the cluster and Git, field by field (live value → value in Git) |
| `get_app_history` | Past deployments with history id, commit and author, and who deployed if Argo CD recorded it |
| `list_resources` | Resources of an app with their state, including pods, ReplicaSets and hooks. Filter by kind, name and state |
| `get_resource` | Live manifest of one resource |
| `get_rollout` | Argo Rollouts progress: whether a promotion is waiting and since when, canary steps, the images of the serving and the newest version, and older versions whose pods still run |
| `get_events` | Kubernetes events of a resource. Without `kind` and `name`, only the events of the Application itself |
| `get_logs` | Logs of several pods merged by time. Choose the time range, number of lines, search text, container, or the container before the last restart |
| `wait_for_app` | Wait until an app is healthy, has failed or waits for a promotion, then show the result. 50 seconds by default, at most 600 (`timeout`) |

### Changing

Listed only when [some app is allowed](#allowing-changes). `instance` and `app` are required, and every change takes [two calls](#how-changes-work).

| Tool | Description |
|------|-------------|
| `sync_app` | Deploy the newest commit in Git (a sync). `prune: true` also deletes resources that are gone from Git |
| `promote_rollout` | Go on with a Rollout that waits for a promotion. For a canary with steps left, say whether to go on until the next pause (`to: "next"`) or to the end (`to: "full"`) |
| `rollback_app` | Deploy a past version again, by its history id (`id`) from `get_app_history` |
| `abort_rollout` | Stop the running update of a Rollout. All users get the previous version |
| `retry_rollout` | Start an aborted update of a Rollout again from the beginning |
| `terminate_sync` | Stop a running sync or rollback. What it applied so far stays |

## Usage Example

A typical natural-language flow, as orchestrated by the MCP client:

1. User: "What is the state of shop.example.com?" → `search_apps` finds the app by its address, and `get_app` shows its state.
2. User: "What would a sync change?" → `get_app_diff` shows the changed fields and the resources that would be created.
3. User: "Deploy it." → `sync_app` checks which commit, images and fields change, then deploys and reports the result. If the new version waits for a promotion, the result says so.
4. User: "Any errors in the new version?" → `get_rollout` shows the hash of the new version, and `get_logs` with `pod: "<hash>"` and `filter: "error"` searches only its pods.
5. User: "Promote it." → `promote_rollout` compares the serving and the newest version, then goes on.
6. User: "Go back to the previous version." → `get_app_history` finds the history id. `rollback_app` checks the differences from the current version, then rolls back.
7. User: "Is production on the same version?" → `get_app` once more with `instance: "prod"` to compare.

If the app name has a typo, the tools suggest similar names. Argo CD answers with a permission error (403) for apps that do not exist too, so the name is compared with the apps you can see to tell a typo from a missing permission.

## How Changes Work

Every tool that changes something takes two calls:

1. The first call changes nothing. It returns a preview of what would change, and a code.
2. If the preview fits your request, the agent repeats the call with `confirm: "<code>"`. Your request is the approval, so the agent is told not to ask again, unless the preview shows something you may not expect, such as a warning, another version or a deletion.
3. If what would change is different by then, nothing is carried out and a new preview is returned.
4. After the change, the tool waits up to 50 seconds and reports whether the app is healthy, has failed or waits for a promotion. `wait_for_app` goes on waiting if it takes longer.

Good to know:

- **A sync does not include the promotion.** When you only ask to deploy, the agent is told to stop once the new version waits for a promotion. Ask for both, as in "deploy it and promote it", to let it go on.
- **Commit**: the preview of `sync_app` looks for new commits first, and the second call deploys exactly the commit of the preview. For auto-sync apps, the preview shows the last comparison that Argo CD made. Argo CD refuses a fixed commit for them, so they get the newest one at that moment, and the result says so if it is another one.
- **When users get it**: for a Rollout, the preview says whether all users get the new version at once, after a promotion, or in canary steps. Going back to a BlueGreen version whose pods still run, or retrying an update right after it was aborted, can switch at once without a promotion. For a Rollout with a `workloadRef`, the preview does not tell.
- **Rollback**: Git stays as it is, so the next sync deploys the newest commit again. A rollback runs no hooks and deletes no resources. Argo CD refuses it for auto-sync apps; revert the commit in Git instead.
- **When it is not possible**: a missing sync permission, a sync window or another running operation is reported instead of a preview. The permission for a promotion and other Rollout actions cannot be checked in advance. Without it, Argo CD refuses the change when it is carried out.
- **When the answer gets lost**: the request is not sent again. The state of the app shows whether it was carried out; if it does not, the result says that this is unknown.

## How Reading Works

- **Addresses** (`search_apps`): pass a full address such as `https://shop.example.com/cart` or only the domain; the path is ignored. It finds the domains of Ingress, LoadBalancer and Istio `VirtualService` resources, and those written in `link.argocd.argoproj.io/...` annotations. For a domain that is routed another way, add an alias.
- **Differences** (`get_app_diff`): the same values as on the Argo CD web page, from the last comparison that Argo CD made. The result shows its time and commit.
- **Rollouts** (`get_rollout`): BlueGreen and Canary are supported. It shows why and since when a rollout is paused, and the time at which it continues by itself if there is one.
- **Logs** (`get_logs`): reads up to 20 pods, newest first, and shows the last 200 lines (at most 2,000) of the merged result. With a search text it searches the whole last hour; change the range with `since`. A leading `!` finds the lines without the text. When a pod has several containers, it picks the application container instead of a sidecar and says which; pass `container` to read another.

## Saved Files

| Location | Content |
|----------|---------|
| `~/.argocd-mcp/instances.json` | The servers file you create |
| `~/.argocd-mcp/sessions/` | SSO sessions, readable only by you. After the folder is deleted, the next call signs in again |
| `~/.argocd-mcp/audit.log` | Audit log. For changes it also keeps what was sent |

This folder holds sign-in data. To keep Claude Code from reading it with its file tools, add this rule to `~/.claude/settings.json`. It does not cover every shell command.

```json
{
  "permissions": {
    "deny": ["Read(~/.argocd-mcp/**)"]
  }
}
```

## Safety & Constraints

- **Allowed apps only**: only the apps you allowed can be changed, and only with the six tools above. There is no way to create, edit or delete apps, to edit or delete resources, to restart or enter pods, to sync only some resources, or to use force or replace.
- **No approval prompt**: this server does not ask for an approval of its own. The agent fills in the code. To approve each change yourself, do not let your MCP client run these tools automatically.
- **Not a replacement for RBAC**: the list of allowed apps binds only the tools of this server. It cannot stop an agent that uses the `argocd` CLI or the saved session from a shell. Use the permissions of Argo CD (RBAC) for changes that must not happen.
- **Reading changes nothing**: apart from signing in, the reading tools send only `GET` requests to Argo CD. They do not ask for a refresh either, because a refresh alone can start a deployment of an auto-sync app. The preview of `sync_app` asks for one, but only when auto-sync is off. When its cache has no data for an app, Argo CD compares that app again by itself, as it does when you open the app in the web page.
- **Tokens go only to the registered address**: the SSO refresh token goes only to the SSO address that this server announces. Redirects are not followed; the new address is reported instead.
- **No secret logging**: credentials are never written to tool results, logs or the audit log.
- **Secrets of your apps**: Argo CD hides the values of Secrets, and `get_app` leaves out Helm values. Values written directly into environment variables and the content of logs do appear in `get_resource`, `get_app_diff` and `get_logs`.
- **Long results** are cut at 40,000 characters, with a hint on how to narrow the request.
- **Supported versions**: written against the API definitions of Argo CD v3.0 and v3.4. The SSO sign-in was checked with v3.0, and the reading tools with v3.0 and v3.8. The tools that change something were checked on local installations of v3.0 and v3.4 with Argo Rollouts v1.8.
- **Apps in any namespace** are not supported: `search_apps` lists applications outside the namespace of Argo CD, but the other tools report that they are not supported.

## Development

```bash
npm run build
npm run lint
npm test
```

The tests use a fake Argo CD server and a temporary home directory. They touch neither a real server nor your browser. The sign-in tests use port 8085, so it has to be free.

## License

[MIT](./LICENSE)
