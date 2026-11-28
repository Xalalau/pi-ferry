# pi-ferry

Use a local model from the **Agent timeline in Ferry Web**. Run one connector beside Ferry and your inference server. From an authorized browser you can send a prompt, read the final answer and choose a follow-up in the same conversation. You don't need a Telegram bot, a Pi TUI or an existing Pi Web session.

**The timeline is shared, not a private chat.** Only enrolled devices can operate AI, but other joined devices and integrations with `read` or `read_write` access can read prompts and replies. Don't send credentials or private session data. Files shared in Ferry are not model input.

## Quickstart

### 1. Authorize your browser and enable local AI

You need a joined browser and a [Ferry Web and Server build with local AI](https://github.com/Xalalau/ferry/blob/main/docs/user-guide.md#local-ai). Local AI is off by default. If upgrading Ferry to get the feature, back up the stopped Ferry data volume first.

1. In Ferry Web, open **Settings → AI integrations** and copy **This device ID** from each browser that should operate AI.
2. Set `FERRY_AI_OPERATOR_DEVICE_IDS` in the **Ferry server's** environment to the copied IDs, separated by commas. These are device IDs, not display names, tokens or the shared join password. Restart Ferry with the updated environment. For source Compose, edit `.env` beside Ferry's `compose.yaml`, then run `docker compose up -d` from that deployment directory with the same project, volumes and overrides. A plain container restart doesn't apply `.env` changes. An empty or malformed list grants no access.
3. Return to **Settings → AI integrations** in the enrolled browser. Turn on **Enable local AI**, then use **Open Agent timeline** (the button uses the actual timeline name, e.g. `Agent (2)`). Don't create a timeline named Agent yourself: Ferry binds by ID, not name. **Connector offline** is expected at this point.
4. Go to **Settings → Integrations → Manage tokens → New token**. Enter a **Token name**, set **Access scope** to **AI bridge** (`ai_bridge`), then choose **Generate token**. If prompted, enter the *local app password*. Save the value now; Ferry does not show it again. The token is bound to the enabled timeline. A device token, `read_write` token or model API key won't work.

### 2. Save the token privately on the connector host

Use a trusted POSIX account and a **local interactive Bash shell**. This example refuses to reuse an existing directory. Paste the token at the hidden prompt, not into the command line:

```bash
(
  set +x; set -eu; umask 077; set -C
  dir="$HOME/.ferry-pi-private"
  mkdir -m 700 -- "$dir"
  IFS= read -r -s -p 'AI bridge token: ' secret; printf '\n' >&2
  builtin printf '%s\n' "$secret" > "$dir/bridge.token"
)
```

Use an absolute path without symlinks: an owner-only directory (`0700`) and a regular, single-link file owned by that same account (`0600` or `0400`). Keep it outside the checkout. Don't put the value in chat, shell history, a URL, logs or an environment variable.

### 3. Start the connector, not a model server

Have an **already running local inference server** with the model loaded and its exact model ID handy. It must accept text-only streaming `POST /v1/chat/completions` (OpenAI-compatible SSE) without a provider key. Ferry and the model must be reachable from the connector at **different** literal `http://127.0.0.1:PORT` origins. No `localhost`, `/v1` suffix or trailing slash. Loopback inside another container points to that container, not the host. For a LAN browser plus a host-side connector, see [Ferry's loopback Compose override](https://github.com/Xalalau/ferry/blob/main/docs/docker-deployment.md); don't expose the model on the LAN.

Use Node.js ≥22.19.0 and npm. For a new checkout, run these commands outside Pi's extension directories:

```sh
git clone https://github.com/xalalau/pi-ferry.git
cd pi-ferry
npm ci --ignore-scripts --no-audit --no-fund
```

If you already have a prepared `pi-ferry` checkout with its locked dependencies, use it as-is. The matching helpers under `dist/lib/` are committed; there is no connector build or global Pi installation step. In that directory, run the following in the foreground, replacing the example ports and `your-local-model` with your actual values:

```sh
env -i PATH="$PATH" node ferry/connect.mjs \
  --ferry-origin http://127.0.0.1:42817 \
  --token-file "$HOME/.ferry-pi-private/bridge.token" \
  --model-origin http://127.0.0.1:8081 \
  --model-id your-local-model
```

For offline usage help, run `npm run ferry -- --help` from the checkout. The npm script keeps the legacy package name in its banner; it invokes the same `ferry/connect.mjs`, not the Telegram extension.

The connector starts a dedicated Pi SDK conversation. It does not start Ferry, load weights, discover models, run tools or attach to a personal session. Use an inference server you trust not to log sensitive prompts or forward them elsewhere; a loopback address alone doesn't guarantee that.

### 4. Check the connection and send your first turn

Wait for **Connector online** in the managed timeline. That's a heartbeat from Pi, **not** a model health check. Open **Commands** (or type `/`): if your catalogue offers **`/start`**, select it and press **Send**. On the five-command baseline, `/start` is not a control; choose **`/help`** or **`/status`** instead. Selecting a command only fills the draft. Don't send an unlisted slash command expecting it to operate Pi; it can be treated as literal model input.

Send a short text such as `Suggest two names for a small ferry.` A final reply tests the model path. If the reply offers buttons, choosing one submits a follow-up. In Default and ordinary named timelines, messages are just shared Ferry content.

## Stop, recover and diagnose

- **Stop a turn:** `/abort` interrupts the connector's active turn and keeps waiting turns. `/stop` also clears waiting turns. Neither shuts down the connector.
- **Stop the connector:** press **Ctrl-C** in its terminal (or send `SIGTERM`); closing the browser won't stop it. The online indicator expires. Turn off **Enable local AI** to disable AI without erasing shared history. Revoke the dedicated token in **Manage tokens** on the issuing device when no longer needed.
- **Disabled switch or missing AI bridge scope:** check the Ferry build, the device ID in *this* browser, the server's effective allowlist after restart, and that local AI is enabled before token issuance.
- **Offline or startup refusal:** check the worker's redacted failure stage, loopback addresses from its network namespace, token file permissions, current grant and checkout dependencies. Run only one connector for the binding. If `/status` works but a prompt fails, check the inference server's model ID and streaming interface, not the device allowlist.
- **Uncertain send or lost reply:** use **Check receipt** on the submitting device and inspect the timeline before sending again. The reply may already have been published. Resolve grant or connection problems, wait for the previous connector to go offline, then restart deliberately. The invocation above starts with fresh in-memory Pi context; it doesn't replay Ferry history.

## Source, dependencies and license

The [connector reference](ferry/README.md) covers runtime limits, credential checks and code reuse. Run `npm run test:ferry` for the isolated connector tests; no live service or real model is required. The worker uses the locked Pi SDK and OpenAI-completions adapter, plus command, button and reply helpers from the fork's own build. It reuses the existing bridge implementation rather than requiring a new bot or a reinstall of the installed patch.

Use this checkout or a prepared local tree, not an npm registry install. The private package includes `ferry/*.mjs`, `ferry/README.md` and `ferry/NOTICE` for offline distribution; inclusion does not auto-load the connector. The default Pi extension remains `dist/pi-telegram/index.js` for compatibility.

Telegram is a **separate compatibility path**, not part of Ferry setup. This is a source fork of [llblab/pi-telegram](https://github.com/llblab/pi-telegram) v0.60.1 (`32bdf81`); `@llblab/pi-telegram` on npm is upstream, not this connector. For the retained extension and the source port of the installed host patch, see the [Telegram companion guide](docs/telegram-companion.md) and [managed host port inventory](docs/service-host.md#provenance-and-port-inventory). See the [documentation index](docs/README.md) for the full map.

[MIT license](LICENSE), Copyright (c) 2026 llblab. Preserve the [connector notice](ferry/NOTICE); dependencies retain their own licenses.
