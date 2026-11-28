# Ferry connector reference

**Start with the [Ferry Web → local Pi quickstart](../README.md#quickstart)** for the Settings screens, operator device ID, server restart, token issuance and private-file example. [`connect.mjs`](./connect.mjs) is a foreground worker for one managed Ferry timeline. It is not an auto-loaded Pi extension, a model server or a bridge to an open terminal. The Telegram extension does not load it.

## Launch contract

Run once from the root of the `pi-ferry` checkout, using a trusted Node binary and a private console. `npm run ferry -- --help` prints usage without credentials, SDK startup or a connection. The following connects a worker to two **existing** services; substitute the actual ports and model ID:

```sh
env -i PATH="$PATH" node ferry/connect.mjs \
  --ferry-origin http://127.0.0.1:42817 \
  --token-file "$HOME/.ferry-pi-private/bridge.token" \
  --model-origin http://127.0.0.1:8081 \
  --model-id your-local-model
```

| Required input | What the worker checks |
| --- | --- |
| `--ferry-origin` | Literal `http://127.0.0.1:PORT`, port 1–65535, no leading zero, path, credentials, query or fragment. The only worker calls are `POST /api/v1/ai/claim` and `POST /api/v1/ai/result`. |
| `--token-file` | Absolute canonical POSIX path with no symlinks. All ancestor directories must belong to root or the worker's effective user and must not be group/world-writable (except a root-owned sticky directory). The immediate directory must belong to that user and grant no group/other access. Use a regular file with the same owner, one link, mode `0400` or `0600`, containing just the issued `ai_bridge` value on one line. |
| `--model-origin` | Same origin syntax but a **different port**, in the worker's own network namespace. The worker appends `/v1/chat/completions`. No DNS, proxies, redirects or cloud fallback. The model service does not receive the Ferry authorization header. |
| `--model-id` | Exact ID served by your already loaded local model. Starts with an ASCII letter or digit; up to 128 characters from letters, digits, `.`, `_`, `:`, `/`, `-`. IDs containing a credential-like value are refused. No model discovery or download. |

Use plain Node, without preload/inspector flags, `NODE_OPTIONS` or debug tracing. The checkout's [manifest](../package.json) requires Node ≥22.19.0; its [lockfile](../package-lock.json) supplies the matching Pi peers. Offline distributions of this private package include `ferry/*.mjs`, this guide and [NOTICE](./NOTICE); the default package extension remains the Telegram entrypoint and does not load the connector. Use the checkout or a prepared local tree, not an npm registry package. The plain `.mjs` connector needs no compilation. A fresh clone needs `npm ci --ignore-scripts --no-audit --no-fund`; a prepared clone needs neither reinstallation nor a rebuild. If compiled helpers are missing or from a different revision, use a clean matching checkout, not a global Pi install or another worker's `dist/`.

## What a turn does

Ferry accepts an explicit **Send** or reply choice from an authorized device. Each worker start gets a new client ID. The worker polls for jobs; this poll is also its heartbeat. A claim identifies the binding generation, interaction and lease. The worker returns the final result with those identifiers and waits for a publication receipt. Ferry owns the waiting queue, not Pi.

With the launch above, Pi creates an in-memory session in a private temporary directory with an empty resource loader. No personal Pi sessions, project instructions, tools, skills, extensions, templates, files or ambient provider credentials are loaded. Follow-ups can use earlier turns from this conversation. Settings, status and errors are not model input. The model must support text-only OpenAI-compatible streaming SSE with a terminal `finish_reason`. Inference is sent to that port only; verifying local weights, egress and backend logging is the operator's responsibility.

Ferry's **Commands** chooser is the source of truth for the connected versions. On the baseline pair, `/help`, `/status` and `/queue` don't use the model. `/status` reports the Pi session, not model health. `/abort` cancels the captured turn and keeps waiting prompts. `/stop` also asks Ferry to clear waiting prompts; check the reported count. Neither control kills the model server. Don't treat a command listed in the separate Telegram guide as a Ferry command.

Only completed, visible assistant text is published, not token deltas, tool blocks, structured reasoning or raw provider errors. A truncated, empty or over-64-KiB answer produces an error rather than a partial reply. The backend must separate reasoning from visible output; the worker cannot classify arbitrary prose. The basic model binding declares a 32K context and 4,096 output tokens; these are request settings, not hardware or model readiness checks. Limits include one inference request per ordinary turn, 2 MiB per model request, 4 MiB buffered SSE and a 120-second model deadline.

The model can offer ordinary follow-ups using the existing button syntax:

```text
Done.
<!-- telegram_button [[{Details|Show details}{Shorter|Make it shorter}]] -->
```

Ferry displays `Done.` plus **Details** and **Shorter**. The browser receives labels and opaque callback IDs; Ferry stores and resolves the prompts. Choosing **Shorter** submits `Make it shorter` as a user turn, not a Pi command, approval, URL or shell action. This uses the original footer planner, not Telegram transport. The shared timeline and exports are not private even when only one device may operate AI.

## Stop and diagnose

**Ctrl-C** or `SIGTERM` stops polling, cancels this worker's request and releases its in-memory conversation. Ferry's heartbeat expires; closing the browser is not a stop command. Disabling local AI or revoking the bridge token prevents further work, but doesn't erase messages. To rotate a token, stop the worker, regenerate it on the issuing device and provision the new value in a private file. Don't overwrite an unknown file or print the secret to diagnose permissions.

| Symptom or redacted failure stage | What to check |
| --- | --- |
| `configuration` | Check for all four inputs, distinct literal loopback origins, a valid model ID and a secure canonical path. Check file ownership and mode without displaying its contents. |
| `isolated SDK startup` | Use matching source, `dist/lib/`, lockfile dependencies and supported Node in a POSIX environment with writable private scratch under `/tmp`. Don't point the worker at your personal agent directory. |
| `poll/publication` or **Connector offline** | Check that Ferry listens on the specified loopback port, AI is enabled, the grant is current for the managed timeline and there isn't another worker. A changed generation, duplicate claim, ambiguous response or missing receipt stops this activation; it does not retry. Ferry requests have a five-second deadline. |
| **Connector online**, controls work, model turn fails | Check the actual inference listener, ID, `/v1/chat/completions` SSE support and response limits. A heartbeat or `/status` does not exercise inference. There is no automatic retry of the failed turn. |

If an acknowledgement was lost, a result may already be in Ferry. **Check receipt** on the originating device and inspect the timeline before resubmitting. Resolve the cause and wait for the old heartbeat to expire before starting one worker again. A new worker with the basic invocation does not reconstruct context from the timeline. Clearing Ferry history cannot remove copies already received by Pi, a model backend, exports or backups.

## Verify without a live Ferry, Telegram or model service

Tests and fixtures are for the source checkout, not the offline distribution. From the checkout root, run `npm run test:ferry` for the connector suites. To run just the baseline round trip with a clean environment:

```sh
env -i PATH="$PATH" HOME=/nonexistent PI_OFFLINE=1 node --test --test-concurrency=1 ferry/test/connector.test.mjs
```

The [test](./test/connector.test.mjs) spawns the real CLI and Pi `AgentSession` against disposable loopback HTTP fixtures with a synthetic token. It covers no-model controls, same-session follow-ups, literal button prompts, reasoning exclusion, interruption, failure and lost acknowledgements. It does not establish browser rendering, real grant lifecycle or model availability. For a **disposable** integration test only, `env -i PATH="$PATH" node ferry/test/model-fixture.mjs` starts the [SSE fixture](./test/model-fixture.mjs) and prints its ephemeral origin. Use model ID `fixture` with that origin; stop it when done. There is no fake-model switch on the production worker.

## Source reuse and notices

The installed `llblab/pi-telegram` v0.58.3 patch was the reference for this fork; the source port is based on v0.60.1 (`32bdf81`). Use the existing [host port inventory](../docs/service-host.md#provenance-and-port-inventory) for the compatibility layer rather than reapplying the installer or rebuilding the Telegram integration. [`views.mjs`](./views.mjs) imports `parseTelegramCommand`, `planTelegramButtonReply`, `getAgentMessageText` and `stripTelegramCommentMarkupForDelivery` from this checkout's `dist/lib/`. These are internal source dependencies, not a public package API. The worker uses [`session.mjs`](./session.mjs), the public Pi SDK and the `@earendil-works/pi-ai` OpenAI-completions provider. It does not import a bot receiver. See the [MIT license](../LICENSE) and [connector notice](./NOTICE), Copyright (c) 2026 llblab. Dependency notices remain with their packages.
