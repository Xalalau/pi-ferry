# pi-ferry — Pi Web extension

This package connects Ferry's shared **Agent** timeline to a Pi Web session you choose. It installs only the Ferry extension, not Telegram, a model, or the standalone worker. It needs POSIX and Node ≥22.19.0. Connecting requires the reviewed Pi Web 0.18.0 / Pi SDK 1.6.0 build and a Ferry Server/Web with AI compatibility. Installation and command discovery work offline; they do not test that connection.

## Install or remove the local package

Use the Pi Web account and its intended profile (`PI_CODING_AGENT_DIR` if nondefault). Put the **entire folder** in a permanent location with trusted writers, outside Pi's `extensions/` directories. If given an npm-format `.tgz`, verify its digest against a trusted copy, then extract it there first. For example, with a **new** destination in Bash:

```bash
PKG="$HOME/.local/share/pi-packages/pi-ferry-1.4.0"
ARCHIVE=/absolute/path/to/pi-ferry-1.4.0.tgz
( set -eu; umask 077; mkdir -p -- "$(dirname "$PKG")"; mkdir -- "$PKG"; tar -xzf "$ARCHIVE" -C "$PKG" --strip-components=1 )
```

If given a folder instead, use its permanent absolute path as `PKG`. Confirm `package.json` there names `pi-ferry`. **Do not** use `pi install "$ARCHIVE"`: stock Pi can record it as installed but then tries to load the gzip file as an extension. The source repository root is also wrong: it remains the Telegram package.

```sh
pi list             # check personal and project packages before installing
pi install "$PKG"
pi list
```

Choose exactly one Ferry provider. Check for a previous Ferry package, an auto-discovered `extensions/pi-ferry` sibling, and explicit extension paths (settings or `-e`). If one exists, stop; don't combine installs. Leave any independent Telegram extension and its state alone. Local path installation records the path in Pi settings; **it doesn't copy the folder**. Keep that path and its contents stable. No `npm install`, build, install scripts, registry or npm publish is needed. Loading is a separate operator decision; open a fresh regular Pi Web session when ready.

To uninstall, disconnect Ferry first if active, coordinate shutdown of processes using the package, then run `pi remove "$PKG"` with the **same profile and exact path**. `pi list` should no longer include it. This unregisters the path; it doesn't erase the folder, token, saved connection or conversations (run `/ferry-forget` first to delete the saved connection). For an upgrade, remove the old path before installing the new version. No switch, reconnect or reload is automatic.

## Connect one shared Agent

1. On a joined Ferry device: **Settings → Integrations → AI compatibility → Generate AI token**. Save the show-once **AI token**, not a Read only/Read and write API token, privately on the Pi Web host. Use a canonical absolute path (for example `$HOME/.ferry-pi-private/bridge.token`): owner-only directory `0700`, regular single-link file `0600` or `0400`, trusted ancestors. Keep it outside the package, shared profile, and Telegram state. Never paste the value in a command, chat or log.
2. In the regular Pi Web session to share, run `/ferry-connect` without arguments. Confirm the Ferry Server origin **reachable from Pi Web** and the sharing warning. Paste the **AI token** at the token prompt (Enter alone uses one already in `~/.ferry-pi-private/bridge.token`); it is kept in that owner-only file, not sent to the model. After regenerating it in Ferry, use `/ferry-token`. Prefer trusted private HTTPS off loopback. `/ferry-status` reports local status without a token read. After Ferry confirms the registration, the origin, token file path and a token copy are saved as `pi-ferry-connection.json` (`0600`) in the Pi profile; later connects show the saved origin and ask only for consent, re-reading the token file when it is still at that path and otherwise using the saved copy. The receiver then stays on: it reconnects by itself after drops, timeline clears and token changes, and after a Pi Web restart once a Pi Web session loads. `/ferry-disconnect` turns it off (also across restarts); `/ferry-forget` stops it and deletes that file, before connecting to another server or with a token file at a new path.
3. In Ferry, **Open Agent** and send `/start` or a text prompt. This is **one shared timeline**, not a private bot per device/session. Authorized readers can see its messages; senders can ask the selected Pi session to use its tools and reveal context. Share only with trusted operators. To offer another eligible session in the same workspace, run `/ferry-share` there and confirm. Ferry's `/sessions` selects among the shared sessions; sharing doesn't create another Agent or token.
4. To withdraw **only one** session, run `/ferry-unshare` in that shared, **nonselected** Pi session. Wait for pending work/controls to settle. If it is selected, first select another eligible session in Ferry, or send `/disconnect` **in Ferry** when idle with its queue empty and wait for the receipt. Confirm withdrawal in Pi; other shares and the receiver stay online. A withdrawn session cannot be shared again in the same activation. To end the whole activation, run `/ferry-disconnect` in its owner or a still-shared Pi session and confirm. Reconnect and share deliberately if needed. Stopping doesn't undo tool actions, retract messages or delete Pi sessions. Telegram remains independent.

## Commands, menus and optional sharing

In Agent, **Commands** offers the connected catalogue. Choosing a command fills the draft; press **Send** to run it. `/start` opens the main panel. Native menu buttons act on that menu; answer buttons submit literal follow-up prompts, never approve tools. `/queue` shows Ferry's waiting work, not other Pi Web or Telegram turns. `/settings` can hide answer buttons for this session without disabling native controls. Run `/compact` locally in Pi Web while idle.

The live `/model` picker reads the selected Pi SDK’s available chat models, across providers, each time it opens. A button identifies an exact provider/model pair; `/model <id>` works only when unambiguous. A changed catalogue invalidates previous choices. Ferry has no list of cloud or local model names and does not install, load or probe model servers. Provider discovery, credentials and the models a Pi session actually makes available remain Pi’s responsibility.

While a Ferry prompt, action or `/continue` runs, the connector streams its live progress to Ferry: readable thinking, visible text and tool calls with input, status and output (truncated, images as `[image]`, AI tokens redacted). Every AI operator watching the Agent timeline sees it; it is transient and replaced by the final answer. Native commands and other Pi Web or Telegram turns are not streamed. Older Ferry servers without the progress route simply show none.

Templates are private by default. To make selected, no-argument Pi prompt templates available, invoke `/ferry-share templates` **in the already shared Pi Web session** and review which exact names and full bodies all readers of Agent may see. In Ferry use `/start → Prompt templates`, preview the text, then choose **Run**. Merely viewing a template does not call the model. Use the local sharing command again to withdraw consent; this cannot erase previously published previews. Independent Pi and Telegram turns are not forwarded.

## Sending and returning files

Media requires a Server/Web that acknowledges media v1. The live connector offers it on V2 claims; older servers remain text-only. The standalone and restricted workers do not offer media. Select up to 16 files (50 MiB each, 64 MiB combined) with an optional caption, then send once. A prompt reaches Pi only after all its leased files arrive. Pi gets an ordered list of private local paths; PNG, JPEG, GIF and WebP with matching signatures and media types can also reach an image-capable model as native blocks unless Pi blocks images. Other formats are files, not automatically decoded, unpacked or executed.

A text or file **prompt** sent by the operator can produce files. Native commands, template actions and answer-button actions do not themselves grant an artifact lane; if you want a file, send that request as a prompt. For a negotiated prompt in a session with suitable tools, the model can use `ferry_attach({paths:[...]})` with files it writes as direct children of that turn’s private output directory. While a session is shared in a connected media-capable activation, the tool stays declared on all its turns so the tool list does not change between Ferry and local turns; calls outside such a Ferry prompt are refused. No workspace-wide read, symlink, hard link, directory send, unsolicited delivery, or attachment by text marker. Each successful call snapshots the bytes in order; a single final publication carries the snapshots and optional text. Staging is not a delivery receipt. If acknowledgement is lost, inspect the shared timeline and receipt; do not blindly resend.

Temporary inputs and outputs live in a new owner-only `pi-ferry-turn-*` directory under the Pi process’s trusted temporary directory. They are removed when preparation/turn handling ends, including normal failure and cancellation. Abrupt process death may leave an orphan; inspect/remove only known stale directories while the receiver is stopped. Removal is not remote erasure: Pi transcripts can retain captions, names, paths, tool results and inline image bytes; the model/provider and existing session tools can see shared content. Use a trusted workspace, a canonical trusted `TMPDIR`, and trusted senders. Transfer limits bound admitted bytes and result snapshots, not the disk space Pi's existing tools can write. Use an OS quota if the workspace needs one.

### Optional local speech

A recording can always be an admitted file on a media-capable connection; that alone does **not** transcribe it. Speech is off by default. A trusted extension can use `registerFerrySpeechProvider(sessionManager, {localOnly:true, transcribe, synthesize})` from the package's `pi-ferry/voice` subpath, after **local approval for that exact session**. No speech engine or Telegram provider is installed or discovered. In Ferry use `/settings → Local speech` to enable transcription or choose `manual`, `mirror` (voice in, voice out), or `always` replies. A valid `<!-- ferry_voice -->` footer on a confirmed final answer can request audio only if enabled. Actual generated audio is delivered as a file alongside the text. Media the provider has already received cannot be recalled. Keep speech off if other readers of this shared timeline shouldn't receive these results.

Notices: `runtime/LICENSE`, `runtime/ferry/NOTICE`, and `runtime/node_modules/@sinclair/typebox/license`.
