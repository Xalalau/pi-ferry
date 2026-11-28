# Ferry local connector

`connect.mjs` is an **explicitly launched**, single-purpose Pi SDK worker for one managed Ferry timeline. It is not a Pi extension to install or auto-load. It does not attach to a running conversation, launch a model server, listen for browser requests, or use Telegram. There is no service or background startup configuration.

## Provision and run

1. On the intended Ferry instance, enroll the operator device (`FERRY_AI_OPERATOR_DEVICE_IDS` on the server), enable local AI, and issue the dedicated **AI bridge** integration credential for the returned managed timeline ID. Do not substitute a device, read/write integration, bot, or provider key. Ferry checks the grant at the API boundary; the connector has no reason to scan timelines or read other messages.
2. Use a dedicated OS account and trusted local paths. Provision the issued value as a single line in a **new** private file outside the checkout. The worker requires an absolute canonical path, owner-only immediate directory and a current-user-owned regular file with one link and mode `0600` or `0400`. No symlinks, shared-writable ancestors (except root-owned sticky directories such as `/tmp`), FIFOs or devices. Use a private provisioning mechanism. For example, in a local interactive **Bash** shell, with a new directory name:

   ```bash
   (
     set +x; set -eu; umask 077; set -C
     dir="$HOME/.ferry-pi-private"
     mkdir -m 700 -- "$dir"                 # refuse if already present
     IFS= read -r -s -p 'Paste the AI bridge value: ' value; printf '\n' >&2
     builtin printf '%s\n' "$value" > "$dir/bridge.token"
   )
   ```

   Do not put the value in a URL, argv, a filename, shell history, chat or logs. On rotation, stop the worker and provision the replacement securely; do not overwrite unknown files.
3. Identify the actual local Ferry listener and an **already provisioned offline inference engine**, reachable on separate literal `http://127.0.0.1:PORT` origins **from the worker's network namespace**. The model interface is OpenAI-compatible `POST /v1/chat/completions`, streaming `text/event-stream`, terminal `finish_reason`, text-only, no provider key. The binding uses the supplied model ID, not the default Pi model or an endpoint advertised by Ferry. There is no discovery, DNS, automatic download, proxy, redirect, fallback, `/model` selection or LAN/cloud mode. Loopback pins the peer, not what it does with data: the operator must verify local weights, disable forwarding/egress and trust the listener. A reverse proxy to a cloud model is not a local engine. Do not weaken Ferry Host/Origin checks for this worker.
4. From the **fork checkout**, with its matching compiled `dist/lib/` and locked Pi peers already present, launch **one** process. Example ports and model ID below are placeholders; nothing starts by reading this document.

   ```bash
   cd /workspace/ferry-agent
   env -i PATH="$PATH" node ferry/connect.mjs \
     --ferry-origin http://127.0.0.1:8080 \
     --token-file "$HOME/.ferry-pi-private/bridge.token" \
     --model-origin http://127.0.0.1:8081 \
     --model-id YOUR_LOCAL_MODEL_ID
   ```

   Use a trusted Node binary, plain Node invocation (no preload, inspector, HTTP debug or tracing), private console and non-recording local transport. All four flags are required. This source entrypoint needs no connector build or package install. If the fork's compiled helpers are missing, prepare a **separate checkout** with its normal pinned dependency/build process (`npm ci`, then `npm run build`); do not point the connector at an unrelated global Pi installation or build over another worker's `dist`. Verified here with Linux, Node 26.13.1 and the fork's Pi 1.0.0 peers.

## What happens

The worker creates a private temporary working/agent directory and a fresh `SessionManager.inMemory()` conversation with explicit settings, system prompt and empty resource loader. **No** active tools, project instructions, skills, templates, extensions, MCP, files, ambient credentials or session history are enabled. Slash-prefixed prompts are literal text. No compaction, retry, cache warming, telemetry, global fetch, attachment or model selection path is used. Model calls are gated on that session, an owned outstanding run, exact provider/model/base URL, fixed route and a one-request budget. Direct HTTP sends only the model JSON body to the model port, never the Ferry header. The 32K-context/4096-output metadata and 120s request limit are conservative fixed settings, not a probe or a claim that a model is loaded. Oversized/failed turns are not retried.

- Polling `/api/v1/ai/claim` is the heartbeat. Every activation gets a fresh random `client_id`. Generation is pinned from Ferry; a result carries the original client, generation, interaction ID and lease. One prompt occupies the session through publication. Ferry owns the waiting queue, not Pi. `/status` reports the SDK session state, **not** a model health check; `/queue` reports Ferry's count. `/help`, `/status` and `/queue` produce read-only menus with zero inference. Menu clicks require server-resolved `kind:action` and an activation-scoped read-only key; ordinary input cannot request privileged actions through this path.
- `/abort` interrupts only the captured active run and leaves pending prompts; `/stop` also has Ferry clear waiting prompts in its claim transaction. Its reply reports Ferry's `cleared_count` when supplied. The worker waits for the actual outcome before confirming an interrupt. It cannot undo already-performed computation at the inference server.
- A successful turn emits only text blocks from its **final** assistant message. Structured reasoning, tool blocks, hidden comments, streams and provider errors are not relayed. The backend must separate reasoning from visible output; opaque prose cannot be classified reliably. A truncated, empty or over-64-KiB answer yields a bounded error, not partial text. Source settings, menus and errors are never prompts.
- For ordinary reply buttons the model can write `Done.\n<!-- telegram_button [[{Details|Show details}{Shorter|Make it shorter}]] -->` (use an actual newline). The original fork planner projects this to plain text `Done.` and two footer choices; Ferry registers their private prompts and shows only labels and opaque callback IDs. The server owns consumption, expiry and invalidation. Other than the worker's read-only menus, a click is always another **literal user prompt** in this conversation, never shell, a Pi command, an approval, a URL action or a bound method. Unsupported selection/disabled cells are not made actionable. V1 publishes new menus; it doesn't edit existing messages.

## Disconnect and recovery

Ctrl-C or SIGTERM stops polling, cancels only this worker's request and disposes its in-memory context. Ferry's heartbeat expiry determines the offline indicator; closing a browser does not stop the worker. Disable local AI or revoke the **dedicated** grant in Ferry to disarm the binding. This does not erase history. Shared timeline content remains visible to existing readers; it is not a private Pi terminal.

Any ambiguous claim/result response, authorization loss, stale generation, duplicate claim, bad protocol or exhausted activation budget stops this activation. It **does not** rerun inference or retry a publication, even though Ferry supports idempotent publication. A result may have committed before its acknowledgement was lost. Check the device receipt and timeline, resolve the binding/grant and wait for old client liveness to expire before a deliberate restart. A fresh worker has **no previous Pi context** and does not reconstruct it from Ferry history. Fail-closed limits include 4096 distinct claimed IDs per activation, 2 MiB per serialized model request, 4 MiB buffered SSE and 5s Ferry request deadlines. The model call buffer is bounded; no token streaming is sent to Ferry.

## Verify without live state

```bash
cd /workspace/ferry-agent
env -i PATH="$PATH" HOME=/nonexistent PI_OFFLINE=1 node --test --test-concurrency=1 ferry/test/connector.test.mjs
```

The test spawns the actual CLI and Pi `AgentSession` against two disposable loopback listeners (mock Ferry, fake SSE model), private synthetic credential and a temporary HOME. It checks no-model controls, captured leases, one model request per turn, literal slash actions, reasoning exclusion, same-session follow-up, control during a held stream, cancellation, redirect/HTTP failure and lost acknowledgements. It uses the normal provider gate; there is **no** production `--fake` switch. One-shot action consumption between competing devices, real grant lifecycle and UI rendering are Ferry's tests, not properties proved by this mock.

For a parent smoke with a disposable real Ferry, run `env -i PATH="$PATH" node ferry/test/model-fixture.mjs`. The fixture prints only its ephemeral origin; pass that to `--model-origin` with `--model-id fixture`. Most prompts get the two-button `Done.` answer; `Make it shorter` gets `Short answer.`; `fixture:hold` holds the stream for abort/stop. Terminate the fixture after the test. No provider credentials or backend are used.

## Sources and notices

`views.mjs` imports the actual fork build's `parseTelegramCommand`, `planTelegramButtonReply` (`rendering: 'html'` selects **footer projection**, not HTML rendering), `getAgentMessageText` and `stripTelegramCommentMarkupForDelivery`. It does not import the root Telegram extension, callback store or transport. The imported helpers are internal to this pinned checkout, not an undocumented cross-package API or copied vendored fork. Upstream reference: llblab/pi-telegram `0.60.1` (`32bdf81fec1dfc3c5e38d0ef5080d04cbed23379`); research donor `0.58.3` (`40bc9e01deaa2ed4cbd6f45e3ff5fbff96ef4a67`). Preserve the full [MIT notice, Copyright (c) 2026 llblab](../LICENSE) with the fork and any redistributed helper code. Pi is used through its public SDK and OpenAI-completions provider APIs; its dependency notices remain with those packages. No upstream or vendor files are modified by this connector.
