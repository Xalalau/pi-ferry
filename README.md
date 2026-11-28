# pi-ferry

Use Ferry’s shared **Agent** timeline to work in the **same session you have open in Pi Web**. A prompt sent from Ferry uses that session’s conversation, selected model and provider, tools, extensions and project instructions. Pi still owns the files, permissions and tool approvals. **There is no second model to configure or expose.** Telegram can stay connected; no bot, bot token or Telegram patch is needed for Ferry.

**Share a session only with people you trust to operate it.** An authorized Ferry operator can ask Pi to read or change files using its existing tools. An answer can reveal earlier conversation or tool results, and while Pi works on a Ferry turn, Ferry participants can watch its thinking, tool calls and tool output live. Joined devices and integrations with `read` or `read_write` access can read the shared prompts, replies and session names, even when they cannot operate the connector. A private token file, or the copy saved in the Pi profile, is not a sandbox against tools running as the same user.

## Connect your running Pi Web

### 1. Install the Ferry extension in Pi Web’s profile

On POSIX with Node ≥22.19.0, use the account and agent directory of the **Pi Web server**, not a separate TUI profile (set `PI_CODING_AGENT_DIR` if nondefault). Choose **one** install method. Check `pi list` and the profile’s extensions first; if Ferry is already installed, don’t add a second copy. Leave Telegram as it is.

**Local Pi package:** obtain the trusted, generated `pi-ferry-1.4.0` package directory or [build it from a prepared checkout](docs/ferry-pi-install.md). If transferring a `.tgz`, verify and extract it first. Keep the folder at a permanent path outside `extensions/`, then register **that directory**, not the archive or repository root:

```sh
PKG="$HOME/.local/share/pi-packages/pi-ferry-1.4.0"  # replace with the actual package directory
pi install "$PKG"
pi list
```

Pi records the path; it does not copy the package. **Alternative, from a prepared checkout:** `node integrations/pi-ferry/setup.mjs --agent-dir "$HOME/.pi/agent"` installs an `extensions/pi-ferry` sibling after review (substitute the real agent directory). See [installation and rollback](docs/ferry-pi-install.md) for preparation, Docker profiles and removal.

Neither method restarts Pi or activates Ferry. Open a fresh regular session with the extension loaded. See [live connector compatibility](docs/ferry-compatibility.md) for the reviewed Pi Web 0.18.0 / Pi SDK 1.6.0 builds and verification.

### 2. Save the token privately on the connector host

In a joined Ferry browser, open **Settings → Integrations**, enable **AI compatibility** and choose **Generate AI token**. If you use a local app lock, confirm with your local app password **in Ferry**, not in Pi. The show-once **AI token** (`ai_bridge`) lets one connector claim work and return results for the managed Agent timeline. If it was already issued, use its saved file or [regenerate it on the issuing device](#recover-a-live-connection). It is not a device login, a general history reader or a model key. **Manage API tokens** issues ordinary **Read only** / **Read and write** tokens for other integrations; neither scope works here.

**Live Pi Web:** skip the file; paste the token when `/ferry-connect` asks for it (step 3). The recipe below is for the standalone worker, or if you prefer to prepare the file yourself.

On the host that will run the connector, use the connector’s POSIX account and a **local interactive Bash shell**. It refuses to reuse an existing directory. Paste the value at the hidden prompt, not into the command:

```bash
(
  set +x; set -eu; umask 077; set -C
  dir="$HOME/.ferry-pi-private"
  mkdir -m 700 -- "$dir"
  IFS= read -r -s -p 'Ferry AI token: ' secret; printf '\n' >&2
  builtin printf '%s\n' "$secret" > "$dir/bridge.token"
)
```

Use a canonical absolute path **as seen by the connector** (inside the Pi Web container if applicable), outside the checkout and shared profile. The account must own the `0700` directory and regular, single-link `0600` or `0400` file. No symlinks; use trusted non-writable ancestors. Keep the value out of chat, command arguments, shell history, environment variables, URLs and logs. Pi Web needs this file only until its first confirmed connection, which saves a copy in the Pi profile (step 3).

### 3. Activate from the session you intend to share

In that regular **Pi Web** session, run **`/ferry-connect`** without arguments. Enter the **Ferry Server origin reachable from Pi Web** (not the Pi Web URL or a model endpoint). Review the destination and permission warning, then **paste the AI token** at the token prompt (Enter alone uses a token already in `~/.ferry-pi-private/bridge.token`). The value goes only to the extension, which keeps it in that owner-only file (`0700` directory, `0600` file); it is not sent to the model or written to the session. Neither installing the extension nor generating the token publishes a session. After regenerating the token in Ferry, run **`/ferry-token`** and paste the new one: the running receiver reconnects with it immediately, without another consent.

Once Ferry confirms the registration, the connector saves that origin, the token file path and a copy of the token in the Pi Web profile as `pi-ferry-connection.json` (owner-only `0600`, in `PI_CODING_AGENT_DIR` or `~/.pi/agent`). A later `/ferry-connect` shows the saved origin and asks only for your consent to share the session. It reads the token file again if it is still at the saved path (so a regenerated token written over it is picked up and saved) and otherwise uses the saved copy. To change the server, run **`/ferry-forget`**, then `/ferry-connect` again.

**Always on** (`Decided (Victor, 2026-11-28)`). Once connected, the Pi Web process keeps serving Ferry until `/ferry-disconnect` or `/ferry-forget`. When the connection drops — Ferry restarted or unreachable, the Agent timeline cleared, AI compatibility turned off and on, the token regenerated, a lost acknowledgement — the receiver registers again by itself, retrying after 1, 2, 4… up to 10 seconds, without notifications and without replaying a claimed turn (Ferry marks it unknown). It re-attaches the last selected session, reopening it if needed, or creates a fresh one if it is gone. After a Pi Web restart it comes back as soon as any Pi Web session loads, for example when a browser opens Pi Web; extension code cannot run before that. In Docker, the profile volume keeps the saved copy when the container is recreated, even if the token file lived in the container's home. Anyone who can write the profile can already replace the extension, so a group-writable profile is accepted.

**Docker example:** suppose Ferry publishes its server port as `192.168.1.20:42817->42817/tcp` on the host’s private interface. If the Pi Web container can reach that interface, enter **`http://192.168.1.20:42817`**. Substitute your actual private IP and published port; no path or trailing slash. `http://127.0.0.1:42817` in the Pi Web container reaches *that container*, not a sibling or its host. Prefer private HTTPS with a verified certificate: on plain LAN HTTP, anyone who can intercept the connection can see the token and messages. Do not publish a model port.

### 4. Send a turn from Ferry

Choose **Open Agent** under **Settings → Integrations**. When **Connector online** appears, send `/start` for the panel or `/help` for controls. Type a prompt such as `Use the read tool to summarize the public README in this workspace.` and press **Send**. The final text appears in Ferry; the turn belongs to the selected Pi Web conversation. A heartbeat or `/status` alone does not test the model.

With a media-capable Ferry Server/Web and the live extension, select files in **Agent**, add an optional caption and press **Send**. That explicit selection is submitted together; separate sends are separate prompts. Ordinary timelines and previously shared files are not forwarded. The selected Pi gets real file bytes and, when supported, image blocks. It can return generated files with `ferry_attach`, alongside final text and optional one-shot follow-up buttons. [File limits, temporary storage, tool permissions and receipt recovery](integrations/pi-ferry/PACKAGE.md#sending-and-returning-files). A follow-up is a prompt, not tool approval. A text-only connector cannot accept file prompts; remote tool approval is not provided.

**Live progress.** While a Ferry turn runs, the connector sends Ferry snapshots of that turn's work: readable thinking, visible text, and each tool call with its input (for example the `bash` command or the `read` path), status and output. Long text is truncated, images appear as `[image]`, and AI tokens are replaced with `[redacted]`. **Every Ferry AI operator watching the Agent timeline sees this progress**, not only the sender. It is transient and not part of the final reply. A Ferry server without the progress route shows none, and the turn is unaffected. Ordinary Pi Web and Telegram turns are never streamed. `/model` asks the selected Pi session’s SDK for its currently available models across providers, including local ones. There is no connector model list to maintain. Each new picker reads again, and a withdrawn choice cannot select a replacement. Choose by provider and model; browsing does not start inference or change the active model. Run `/queue` to inspect waiting Ferry turns, not other Pi Web or Telegram work. For compaction, run Pi’s native `/compact` **in Pi Web** while idle, not from Ferry.

## Choose, withdraw or stop

**Shared** means eligible to appear in Ferry’s `/sessions` picker for this activation. **Selected** means the one session that receives new Ferry turns. There can be several shared sessions, or none selected. They use the **same Agent timeline and token**; switching sessions does not create a private chat. Opening a different tab in Pi Web does not select it in Ferry.

| Where | Action | Effect |
| --- | --- | --- |
| Pi Web | `/ferry-status` | Check the local receiver and whether **this session** is selected, shared but not selected, or not shared, without reading the token. You can cross-check the selected entry (`→`) in Ferry’s `/sessions active` or `/sessions archived`. |
| Pi Web | `/ferry-connect` / `/ferry-share` | Connect shares **and selects** this first session. To offer another regular session in the same workspace, open it and confirm `/ferry-share`; that does **not** switch Ferry to it. No personal session directory is published. |
| Pi Web | `/ferry-share templates` | Optional, off by default. Approve specific loaded prompt templates for this session. Their **full contents** can be shared in the Agent timeline. In Ferry, `/start` → **Prompt templates** → choose → review → **Run**. [Limits and revocation](docs/ferry-pi-install.md#optional-share-prompt-templates-from-this-session). |
| Ferry | `/sessions` / `/new` | Select from eligible, explicitly shared sessions. Confirm `/new` to create, share and select a regular persistent Pi Web conversation in this workspace. |
| Ferry | `/queue`, `/abort`, `/stop` | `/queue` shows Ferry’s waiting turns only. `/abort` interrupts Ferry’s active turn or, when there is none and the selected Pi session is busy, whatever that session is doing (a Web turn, retry or compaction; `Decided (Victor, 2026-11-28)`); it keeps waiting turns, and `/stop` also clears them. The reply says whether Pi confirmed the stop or only received the request. Neither rolls back tool effects or stops the receiver. |
| Ferry | `/disconnect` | When idle with an empty Ferry queue, detach the selected session. It remains shared and the receiver stays online. |
| Pi Web | `/ferry-unshare` | In the **nonselected, idle session** to withdraw, unshare just that session. If it is selected, first wait for idle and an empty Ferry queue, send `/disconnect` **in Ferry** and wait for its receipt. Confirm only the “Withdraw only this session” dialog, not a whole-receiver disconnect. |
| Pi Web | `/ferry-token` | Paste a regenerated AI token. It replaces the private token file and the saved copy; a running receiver reconnects with it at once. |
| Pi Web | `/ferry-forget` | After confirmation, stop the receiver and delete the saved Ferry server and AI token from the Pi profile. The next `/ferry-connect` asks for the server and token file again. |
| Pi Web | `/ferry-disconnect` | From any Pi Web session, stop the **whole Ferry receiver** and withdraw its sessions. It stays off, also after Pi Web restarts, until `/ferry-connect` (which then asks only for consent). Pi conversations and Telegram remain intact. Closing a browser is not a disconnect. |

## Recover a live connection

- **Want to share a withdrawn session again?** Its ID is retired for this activation so old picker choices cannot regain access. Once work has settled, stop the receiver with `/ferry-disconnect`, start a fresh activation with `/ferry-connect` and explicitly share the sessions you want. `/ferry-share` alone cannot restore the withdrawn session in the old activation.
- **Offline?** Use `/ferry-status` locally in Pi Web; **Connector online** in Ferry reports a heartbeat, not which session is selected. Check the compatibility or registration stage, the Ferry origin from the Pi Web container, file path/permissions and current AI grant. While the receiver retries, `/ferry-status` shows the attempt and the failing stage. If the token was regenerated, run `/ferry-token` and paste the new one; if the server moved, run `/ferry-forget`, then `/ferry-connect`. Use one receiver per binding.
- **Lost or exposed token?** Stop the receiver. On the **issuing device**, go to **Settings → Integrations → Manage AI token** and regenerate it (or revoke it if finished). Ferry cannot show the old value again. Regeneration invalidates it for new requests; save the show-once replacement using a **new** private directory/file, run `/ferry-forget` to drop the saved old token, then `/ferry-connect` with that path. For a token that was only regenerated, not exposed, `/ferry-token` with the replacement is enough: the running receiver reconnects with it. Turning off AI compatibility is not erasing history.
- **Turn shown as failed or unknown?** The connector has no turn time limit: long prefills and Pi's own compaction are part of the turn. A turn is withheld only when something else wrote to that Pi session meanwhile (a prompt or command from Pi Web or Telegram) or Ferry stayed unreachable for more than about 11 seconds. The Pi Web log (`docker logs pi-web-container`) has one `[pi-ferry]` line with the reason, without message content.
- **Uncertain send or lost reply?** Use **Check receipt** on the submitting device and inspect both the Ferry timeline and the Pi session before sending again. A tool may already have run or a reply may already be published. Reconnection never replays Ferry history or a claimed turn. After a Pi Web restart only the last selected session is published again; share other sessions deliberately.

## Standalone worker

Want a separate, tool-free conversation instead? Follow the **[standalone quickstart and diagnostics](ferry/README.md#standalone-quickstart)**. Only that worker needs its own loopback inference endpoint. The [restricted Web source integration](docs/ferry-web-host.md) is for integrators providing a special tool-free session factory, not for connecting an existing Pi Web session.

## Source and license

pi-ferry implements [Ferry’s open AI connector protocol](https://github.com/Xalalau/ferry/blob/main/docs/ai-connector-protocol.md); Ferry’s AI compatibility setting and AI token also work with other compatible connectors. See the [documentation index](docs/README.md) and the [connector reference](ferry/README.md) for runtime limits, tests and source reuse.

This is a fork of [llblab/pi-telegram](https://github.com/llblab/pi-telegram) v0.60.1 (`32bdf81`). The upstream `@llblab/pi-telegram` registry package is **not** the Ferry connector. The checkout root retains Telegram’s default entrypoint. See the [Telegram companion guide](docs/telegram-companion.md) and [host port inventory](docs/service-host.md#provenance-and-port-inventory). [MIT license](LICENSE), Copyright (c) 2026 llblab. Preserve the [connector notice](ferry/NOTICE); dependencies retain their own licenses.
