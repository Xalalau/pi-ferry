# Standalone Ferry connector reference

To connect **the Pi session already running in Pi Web**, with its actual tools and conversation, follow [Connect your running Pi Web](../README.md#connect-your-running-pi-web). The worker below is the isolated alternative.

[`connect.mjs`](./connect.mjs) runs in the foreground for one managed Ferry timeline. It does not auto-load in Pi, start a model server or attach to an open terminal. The Telegram extension is separate.

## Standalone quickstart

1. **Authorize one connector.** In a joined Ferry browser, open **Settings → Integrations**, turn on **AI compatibility** and choose **Generate AI token**. Confirm in Ferry with your existing local app password if a lock is configured. The show-once **AI token** (`ai_bridge`) is for the managed Agent timeline, not your general Ferry history. [Save it privately on the connector host (hidden Bash prompt)](../README.md#2-save-the-token-privately-on-the-connector-host); pass only the file path to `--token-file`. **Manage API tokens** issues ordinary **Read only** or **Read and write** tokens. Neither those tokens nor a model API key can substitute. **Connector offline** is expected until the worker is running.
2. **Provide the model.** Start a trusted local inference server, load the model and note its exact model ID. The server must accept text-only streaming `POST /v1/chat/completions` (OpenAI-compatible SSE) without a provider key. The worker starts a dedicated Pi SDK session, not Ferry or a model server; it does not discover or download weights. Loopback does not guarantee the backend won’t log or forward prompts.
3. **Check reachability.** Ferry and the model must listen on **different** literal `http://127.0.0.1:PORT` origins as seen by the worker. No `localhost`, `/v1` suffix or trailing slash. A container’s loopback is not the host’s. For a LAN browser plus a host-side worker, see [Ferry’s loopback Compose override](https://github.com/Xalalau/ferry/blob/main/docs/docker-deployment.md); don’t expose the model on the LAN.
4. **Prepare the checkout.** Use Node ≥22.19.0 and npm on POSIX. For a new checkout, run the following outside Pi’s extension directories. Skip this step if you already have the matching checkout and locked dependencies; no global Pi install or connector build is needed.

```sh
git clone https://github.com/xalalau/pi-ferry.git
cd pi-ferry
npm ci --ignore-scripts --no-audit --no-fund
```

## Launch contract

Run once from the root of the `pi-ferry` checkout, using a trusted Node binary and a private console. `npm run ferry -- --help` prints usage without credentials, SDK startup or a connection. The following connects a worker to two **existing** services; substitute the actual ports and model ID:

```sh
node ferry/connect.mjs \
  --ferry-origin http://127.0.0.1:42817 \
  --token-file "$HOME/.ferry-pi-private/bridge.token" \
  --model-origin http://127.0.0.1:8081 \
  --model-id your-local-model
```

**Send your first turn.** Choose **Open Agent** in Ferry’s Integrations settings. Wait for **Connector online**, then send `/start` for the panel or `/help` for the [16 standalone commands](#standalone-commands). Type a command directly or choose one from **Commands** and press **Send**. Unlisted slash text is not a Pi command. A heartbeat or `/status` does not exercise the model: send `Suggest two names for a small ferry.` (no `/ask` needed) and look for the final text. A reply button submits a follow-up. Messages in Default and ordinary named timelines remain shared content, not prompts. To stop or recover an uncertain delivery, see [Stop and diagnose](#stop-and-diagnose).

| Required input | What the worker checks |
| --- | --- |
| `--ferry-origin` | Literal `http://127.0.0.1:PORT`, port 1–65535, no leading zero, path, credentials, query or fragment. The only worker calls are `POST /api/v1/ai/claim` and `POST /api/v1/ai/result`. |
| `--token-file` | Absolute canonical POSIX path with no symlinks. All ancestor directories must belong to root or the worker's effective user and must not be group/world-writable (except a root-owned sticky directory). The immediate directory must belong to that user and grant no group/other access. Use a regular file with the same owner, one link, mode `0400` or `0600`, containing just the issued AI token (`ai_bridge` scope) on one line. |
| `--model-origin` | Same origin syntax but a **different port**, in the worker's own network namespace. The worker appends `/v1/chat/completions`. No DNS, proxies, redirects or cloud fallback. The model service does not receive the Ferry authorization header. |
| `--model-id` | Exact ID served by your local endpoint. Repeat for 1–16 distinct models; the first is the default for new sessions. IDs start with an ASCII letter or digit and allow up to 128 characters from letters, digits, `.`, `_`, `:`, `/`, `-`. Credential-like values are refused. No model discovery or download. |

**Optional:** repeat `--reasoning-model-id` to enable thinking controls for a subset of the listed models, without duplicates. This declares an endpoint capability; it does not enable reasoning support in the model server. For example, if your one model endpoint serves both `plain` and `reasoner`, replace the last line of the command above with `--model-id plain --model-id reasoner --reasoning-model-id reasoner`. Use `/model` in Ferry to select `reasoner`, then `/thinking` to choose a supported level.

Use plain Node, without preload/inspector flags, `NODE_OPTIONS` or debug tracing. The checkout's [manifest](../package.json) requires Node ≥22.19.0; its [lockfile](../package-lock.json) supplies the matching Pi peers. Offline distributions of this private package include `ferry/*.mjs`, this guide and [NOTICE](./NOTICE); the default package extension remains the Telegram entrypoint and does not load the connector. Use the checkout or a prepared local tree, not an npm registry package. The plain `.mjs` connector needs no compilation. A fresh clone needs `npm ci --ignore-scripts --no-audit --no-fund`; a prepared clone needs neither reinstallation nor a rebuild. If compiled helpers are missing or from a different revision, use a clean matching checkout, not a global Pi install or another worker's `dist/`.

## What a turn does

Ferry accepts an explicit **Send** or reply choice from an authorized device. Each worker start gets a new client ID. The worker polls for jobs; this poll is also its heartbeat. A claim identifies the binding generation, interaction and lease. The worker returns the final result with those identifiers and waits for a publication receipt. Ferry owns the waiting queue, not Pi.

With the launch above, Pi creates an in-memory session in a private temporary directory with an empty resource loader. No personal Pi sessions, project instructions, tools, skills, extensions, templates, files or ambient provider credentials are loaded. Follow-ups can use earlier turns from this conversation. Settings, status and errors are not model input. The model must support text-only OpenAI-compatible streaming SSE with a terminal `finish_reason`. Inference is sent to that port only; verifying local weights, egress and backend logging is the operator's responsibility.

Ferry's **Commands** chooser reflects the connected versions. Use `/start` for the operator panel or `/help` for the catalogue. Opening menus does not call the model. See [Standalone commands](#standalone-commands) for the actions that do.

The standalone worker publishes only completed, visible assistant text, not token deltas, tool blocks, structured reasoning or raw provider errors, and sends no live progress. (The live Pi Web connector additionally streams turn progress; see the [main README](../README.md#4-send-a-turn-from-ferry).) A truncated, empty or over-64-KiB answer produces an error rather than a partial reply. The backend should separate reasoning from visible output; the worker cannot classify arbitrary prose. Explicit `<think>…</think>` (or `thinking`/`reasoning`) blocks are removed, and when a model leaks only a closing tag, only the text after the last one is published; an answer that is only reasoning, or still has a stray tag, is withheld. The basic model binding declares a 32K context and 4,096 output tokens; these are request settings, not hardware or model readiness checks. Limits include one inference request per ordinary turn, 2 MiB per model request, 4 MiB buffered SSE and a 120-second model deadline.

The model can offer ordinary follow-ups using the existing button syntax:

```text
Done.
<!-- ferry_button [[{Details|Show details}{Shorter|Make it shorter}]] -->
```

Ferry displays `Done.` plus **Details** and **Shorter**. The browser receives labels and opaque callback IDs; the worker resolves the follow-up only for the originating session. Choosing **Shorter** submits `Make it shorter` as a user turn, not a Pi command, approval, URL or shell action. This uses the original footer planner, not Telegram transport; existing `telegram_button` footers remain compatible. The shared timeline and exports are not private. Avoid sensitive information in prompts and session names.

## Standalone commands

These 16 controls apply to the managed Agent timeline with a connected standalone worker. They are not arbitrary Pi terminal commands.

| Command | What it does |
| --- | --- |
| `/start` | Open the native panel with session status, context usage and **Model**, **Thinking**, **Queue** and **Settings** controls. |
| `/help` | List the commands without running inference. |
| `/sessions` | Choose Active or Archived, then a list entry. For example, `/sessions active` followed by `/sessions 1` selects from that list. Only sessions created by **this running connector** are available; no personal Pi Web sessions are read. |
| `/new` | Ask for confirmation, then create and select a fresh in-memory session. |
| `/disconnect` | Detach without deleting the conversation or stopping the worker. Reattach via `/sessions` or start afresh with `/new`. |
| `/status` | Show the selected Pi session's state, not the model server's health. |
| `/model` | Choose from the models pinned at launch; `/model <id>` selects a listed model. |
| `/thinking` | Choose a supported thinking level for a model declared with `--reasoning-model-id`. |
| `/settings` | Configure session settings, including time injection into prompts. |
| `/queue` | Review waiting turns, four per page. Select one to Keep/Skip or change Normal/Priority. A stale choice cannot change another item; reopen `/queue`. On a counts-only V2 server, item review is unavailable. Type `/queue clear` to cancel waiting turns without interrupting the active one. |
| `/name <name>` | Rename the selected session (up to 80 UTF-8 bytes). Its name may appear in shared history. |
| `/compact` | Open Pi's native compaction confirmation. Cancel makes no change. Confirm lets the selected local model summarize context if there's enough to compact. |
| `/continue` | Queue a continuation as a model turn. It keeps FIFO order and cannot be promoted. |
| `/next` | Advance to runnable waiting work, interrupting the active turn if needed. A queue containing only skipped items does not interrupt; `/next` does not create a new prompt. |
| `/abort` | Interrupt only this connector's active turn; keep waiting turns. |
| `/stop` | Interrupt the active turn and clear waiting turns; the connector keeps running. |

Create, switch, detach and compact when the session is idle and the queue is empty. If a selection or confirmation expires, reopen the menu. Detaching preserves the session **only for the lifetime of this process**. Exiting the standalone worker loses its in-memory sessions; Ferry messages are unaffected.

## Stop and diagnose

**Ctrl-C** or `SIGTERM` stops polling, cancels this worker's request and releases its in-memory conversation. Ferry's heartbeat expires; closing the browser is not a stop command. Turning off **AI compatibility** or revoking the worker's AI token prevents it from taking further work, but doesn't erase messages. If the token is lost or exposed, stop the worker and open **Settings → Integrations → Manage AI token** on the **issuing device**. Regenerate it (the old token stops authorizing new requests); [save the replacement](../README.md#2-save-the-token-privately-on-the-connector-host) in a new private directory/file. Restart the worker with `--token-file` pointing to that file. Revoke the AI token instead when you're done. Don't overwrite an unknown file or print the secret to diagnose permissions.

| Symptom or redacted failure stage | What to check |
| --- | --- |
| Missing **Generate AI token** | Check that the browser is joined to the intended Ferry Server, its build supports **AI compatibility**, and the setting is on. Complete any local lock prompt in Ferry. An existing AI token is managed on the issuing device. |
| `configuration` | Check for all four inputs, distinct literal loopback origins, a valid model ID and a secure canonical path. Check file ownership and mode without displaying its contents. |
| `isolated SDK startup` | Use matching source, `dist/lib/`, lockfile dependencies and supported Node in a POSIX environment with writable private scratch under `/tmp`. Don't point the worker at your personal agent directory. |
| `poll/publication` or **Connector offline** | Check that Ferry listens on the specified loopback port, AI compatibility is on, the AI token is current for the managed timeline and there isn't another worker. A changed generation, duplicate claim, ambiguous response or missing receipt stops this activation; it does not retry. Ferry requests have a five-second deadline. |
| **Connector online**, controls work, model turn fails | Check the actual inference listener, ID, `/v1/chat/completions` SSE support and response limits. A heartbeat or `/status` does not exercise inference. There is no automatic retry of the failed turn. |

If an acknowledgement was lost, a result may already be in Ferry. **Check receipt** on the originating device and inspect the timeline before resubmitting. Resolve the cause and wait for the old heartbeat to expire before starting one worker again. A new worker with the basic invocation does not reconstruct context from the timeline. Clearing Ferry history cannot remove copies already received by Pi, a model backend, exports or backups.

## Verify without a live Ferry, Telegram or model service

Tests and fixtures are for the source checkout, not the offline distribution. From the checkout root, run `npm run test:ferry` for the connector suites. To run just the baseline round trip with a clean environment:

```sh
env -i PATH="$PATH" HOME=/nonexistent PI_OFFLINE=1 node --test --test-concurrency=1 ferry/test/connector.test.mjs
```

The [control tests](./test/controls.test.mjs) exercise mode-specific help, native menus, scoped session switching and confirmed standalone compaction. The [CLI test](./test/connector.test.mjs) spawns the real CLI and Pi `AgentSession` against disposable loopback HTTP fixtures with a synthetic token. It covers no-model controls, same-session follow-ups, literal button prompts, reasoning exclusion, interruption, failure and lost acknowledgements. It does not establish browser rendering, real grant lifecycle or model availability. For a **disposable** integration test only, `env -i PATH="$PATH" node ferry/test/model-fixture.mjs` starts the [SSE fixture](./test/model-fixture.mjs) and prints its ephemeral origin. Use model ID `fixture` with that origin; stop it when done. There is no fake-model switch on the production worker.

## Source reuse and notices

The installed `llblab/pi-telegram` v0.58.3 patch was the reference for this fork; the source port is based on v0.60.1 (`32bdf81`). Use the existing [host port inventory](../docs/service-host.md#provenance-and-port-inventory) for the compatibility layer rather than reapplying the installer or rebuilding the Telegram integration. [`views.mjs`](./views.mjs) imports `parseTelegramCommand`, `planTelegramButtonReply`, `getAgentMessageText` and `stripTelegramCommentMarkupForDelivery` from this checkout's `dist/lib/`. These are internal source dependencies, not a public package API. The worker uses [`session.mjs`](./session.mjs), the public Pi SDK and the `@earendil-works/pi-ai` OpenAI-completions provider. It does not import a bot receiver. See the [MIT license](../LICENSE) and [connector notice](./NOTICE), Copyright (c) 2026 llblab. Dependency notices remain with their packages.
