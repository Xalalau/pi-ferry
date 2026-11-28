# pi-ferry

**pi-ferry is one implementation of [Ferry’s AI connector protocol](https://github.com/Xalalau/ferry/blob/main/docs/ai-connector-protocol.md).** Ferry’s **AI compatibility** setting and **AI token** also work with other compatible connectors. This guide is specifically for connecting Pi and a local model to the **Agent timeline in Ferry Web**. Run pi-ferry beside Ferry and your inference server. From an authorized browser you can send a prompt, read the final answer and choose a follow-up in the same conversation. You don't need a Telegram bot, a Pi TUI or an existing Pi Web session.

**The timeline is shared, not a private chat.** Other joined devices and integrations with `read` or `read_write` access can read prompts, replies and session names shown in the timeline. Don't send credentials or private session data. Files shared in Ferry are not model input.

## Quickstart

### 1. Generate an AI token in Ferry Web

Use a joined browser on a Ferry Web and Server build with **AI compatibility**. From **Settings → Integrations**, turn on **AI compatibility** and choose **Generate AI token**. If you already use a local app lock, confirm with your existing local app password. This check belongs in Ferry Web; the connector does not need the password.

**Save the token when it appears: Ferry shows the secret only once.** It authorizes this connector for the managed Agent timeline, not access to all your Ferry history. **Manage API tokens** is for other integrations: it issues ordinary **API tokens** with **Read only** or **Read and write** access. Neither an API token nor a model API key can substitute for the **AI token**. **Connector offline** is expected until the worker is running.

### 2. Save the token privately on the connector host

Use a trusted POSIX account and a **local interactive Bash shell**. This example refuses to reuse an existing directory. Paste the token at the hidden prompt, not into the command line:

```bash
(
  set +x; set -eu; umask 077; set -C
  dir="$HOME/.ferry-pi-private"
  mkdir -m 700 -- "$dir"
  IFS= read -r -s -p 'Ferry AI token: ' secret; printf '\n' >&2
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
node ferry/connect.mjs \
  --ferry-origin http://127.0.0.1:42817 \
  --token-file "$HOME/.ferry-pi-private/bridge.token" \
  --model-origin http://127.0.0.1:8081 \
  --model-id your-local-model
```

For one model, that's all you need. If the same endpoint serves several models, repeat `--model-id` for each (up to 16; the first is the default). Add `--reasoning-model-id` for each listed model that supports reasoning levels. The [connector reference](ferry/README.md#launch-contract) has an example. `npm run ferry -- --help` prints usage offline; it invokes the same CLI, not the Telegram extension.

The standalone connector starts a dedicated Pi SDK conversation. It does not start Ferry, load weights, discover models, run tools or attach to a personal session. For persistent, explicitly published sessions in a compatible Pi Web source build, see [optional hosted mode](docs/ferry-web-host.md). That is not a setup step for standalone, and stock Pi Web does not provide its required session factory. Use an inference server you trust not to log sensitive prompts or forward them elsewhere; a loopback address alone doesn't guarantee that.

### 4. Check the connection and send your first turn

Choose **Open Agent** under **Settings → Integrations** to open the managed timeline. Wait for **Connector online**, then send **`/start`** to open the panel. Online means Ferry received a heartbeat, not that the model can answer. You can type a command directly or choose one from **Commands** and press **Send**. `/help` lists the [16 standalone commands](ferry/README.md#standalone-commands), including `/sessions` for this worker's conversations and `/compact` to request context compaction with confirmation. Unlisted slash text is not a Pi command.

Send a short text such as `Suggest two names for a small ferry.` No `/ask` is needed. A final reply tests the model path; `/status` alone does not. If the reply offers buttons, choosing one submits a follow-up. In Default and ordinary named timelines, messages are just shared Ferry content.

## Stop, recover and diagnose

- **Stop a turn:** `/abort` interrupts the connector's active turn and keeps waiting turns. `/stop` also clears waiting turns. Neither shuts down the connector.
- **Stop the connector:** press **Ctrl-C** in its terminal (or send `SIGTERM`); closing the browser won't stop it. The online indicator expires. Turning off **AI compatibility** does not erase shared history.
- **Lost or exposed token:** in **Settings → Integrations** on the issuing device, use **Manage AI token** to regenerate the AI token and save its replacement in a new private file, or revoke it if no longer needed. Regeneration invalidates the old value. Start the connector with `--token-file` pointing to the replacement.
- **Missing Generate AI token:** check that you're joined to the intended Ferry server and its Web build offers **AI compatibility** under **Settings → Integrations**. Complete any local app lock prompt there.
- **Offline or startup refusal:** check the worker's redacted failure stage, loopback addresses from its network namespace, token file permissions, current grant and checkout dependencies. Run only one connector for the binding. If `/status` works but a prompt fails, check the inference server's model ID and streaming interface.
- **Uncertain send or lost reply:** use **Check receipt** on the submitting device and inspect the timeline before sending again. The reply may already have been published. Resolve grant or connection problems, wait for the previous connector to go offline, then restart deliberately. The invocation above starts with fresh in-memory Pi context; it doesn't replay Ferry history.

## Source, dependencies and license

The [connector reference](ferry/README.md) covers runtime limits, credential checks and code reuse. Run `npm run test:ferry` for the isolated connector tests; no live service or real model is required. The worker uses the locked Pi SDK and OpenAI-completions adapter, plus command, button and reply helpers from the fork's own build. It reuses the existing bridge implementation rather than requiring a new bot or a reinstall of the installed patch.

Use this checkout or a prepared local tree, not an npm registry install. The private package includes `ferry/*.mjs`, `ferry/README.md` and `ferry/NOTICE` for offline distribution; inclusion does not auto-load the connector. The default Pi extension remains `dist/pi-telegram/index.js` for compatibility.

Telegram is a **separate compatibility path**, not part of Ferry setup. This is a source fork of [llblab/pi-telegram](https://github.com/llblab/pi-telegram) v0.60.1 (`32bdf81`); `@llblab/pi-telegram` on npm is upstream, not this connector. For the retained extension and the source port of the installed host patch, see the [Telegram companion guide](docs/telegram-companion.md) and [managed host port inventory](docs/service-host.md#provenance-and-port-inventory). See the [documentation index](docs/README.md) for the full map.

[MIT license](LICENSE), Copyright (c) 2026 llblab. Preserve the [connector notice](ferry/NOTICE); dependencies retain their own licenses.
