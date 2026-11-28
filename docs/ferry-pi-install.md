# Install Ferry beside Telegram in one Pi profile

This is an **offline file install**, not `/ferry-connect`. It creates `<agent-dir>/extensions/pi-ferry/` from a prepared, trusted `pi-ferry` checkout. It does not need a token, contact a server, run npm, edit settings, install a Pi package, reload Pi, or open a session. Do **not** install the repository root as a Pi package for this purpose: its default entrypoint is Telegram. There is no need to disconnect Telegram, copy its configuration, or reapply its patch.

## Guided install (recommended)

From a trusted, prepared checkout, in a terminal on the Pi Web host, run as the account that owns the profile:

```sh
node integrations/pi-ferry/setup.mjs --agent-dir "$HOME/.pi/agent"
```

The guided installer shows the destination, number of files and receipt digest before asking to install. It checks the resulting snapshot and prints the digest to keep for an upgrade or removal. On a group-writable Docker profile it first explains the permission risk and asks whether you trust all writers in that group. **No** is the default. It never asks for a token or restarts Pi. Once the extension loads in a fresh regular Web session, [connect that session](../README.md#connect-your-running-pi-web). The steps below give the equivalent noninteractive operations for administrators.

## 1. Choose the profile and inspect (read-only)

Use plain Node ≥22.19.0 on POSIX, in the matching checkout with its committed `dist/lib/` helpers and prepared, locked TypeBox dependency. Use the account that owns the intended **Pi Web agent directory**, in its filesystem namespace. Do not use sudo. Stop if you do not know which agent directory the server uses. Do not change permissions on a running profile to make installation pass.

In Bash, from the checkout root:

```bash
INSTALLER="$PWD/integrations/pi-ferry/install.mjs"
AGENT_DIR="$HOME/.pi/agent"   # replace if the intended server uses another canonical absolute path
GROUP=()                      # default: no group-writable profile parents
node "$INSTALLER" inspect --agent-dir "$AGENT_DIR" "${GROUP[@]}"
```

For an isolated rehearsal, set `AGENT_DIR="$(mktemp -d)"` instead (use the canonical physical path). There is **no default** profile selection. `inspect` reports the absolute target, whether that name is occupied, file count and `sha256`. If occupied, stop: `install` refuses even an empty directory or dangling link. A missing `extensions/` is not created by `inspect`.

**Shared Docker profile:** both the agent directory and its existing `extensions/` must be real directories owned by the installing **effective UID**. Default allowed modes are `0700`, `0750`, `0755`. If either is `0770` or `0775`, it must additionally have the installing account's **effective primary GID**. Supplementary group membership is not sufficient. Only if you trust **every writer in that group**, explicitly set the following and repeat inspection; use the same flag on each operation:

```bash
GROUP=(--trust-profile-group)
node "$INSTALLER" inspect --agent-dir "$AGENT_DIR" "${GROUP[@]}"
```

This is an acknowledgement, **not** a claim that the group has only one member. A writer to either parent can replace the entire extension, even if it is private. Neither option accepts world-writable, special-bit or symlink profile parents. Neither changes their modes. All newly installed snapshot directories must be `0700` and files `0600` even in group mode. A missing `extensions/` is created `0700` and retained on removal.

**Filesystem trust:** use a canonical, stable path on a trusted local filesystem. The installer checks for symlink components and the specified parents' ownership/mode; it does not certify ACLs, mount/container administrators, ancestors above the agent directory, or who can rename any containing directory. Those must already prevent untrusted substitution. Quiesce writers throughout install/check/remove; do not use an adversarial shared volume. Be sure the trusted source cannot change underfoot either. Do not install under another `extensions/` tree.

## 2. Pin, install, then check

Review the checkout, target and inspect output. Keep the reported 64-hex digest in a trusted record **outside the installed tree**, associated with this profile and checkout. The digest is not a credential. Do not derive your expected value from an installed receipt you are trying to verify.

```bash
read -r -p 'Paste the reviewed inspect sha256: ' PIN
node "$INSTALLER" install --agent-dir "$AGENT_DIR" --expect "$PIN" "${GROUP[@]}"
node "$INSTALLER" check   --agent-dir "$AGENT_DIR" --expect "$PIN" "${GROUP[@]}"
```

`install` recomputes the plan, refuses digest drift, reserves the exact sibling exclusively, and publishes `index.ts` last. `check` compares the installed receipt to the retained digest, then verifies every path, byte digest, file type, single-link file, mode, owner and the absence of extra entries. It doesn't load the extension. Do not proceed on an error. A filesystem failure/interruption can leave a partial directory: inspect it manually; there is no force, overwrite, broad cleanup or crash-repair mode.

**Discovery:** stock Pi scans one level under `extensions/` for `.ts`/`.js` files, directories with `index.ts`/`index.js`, or manifests declaring `pi.extensions`. A bare directory `index.mjs` is **not** auto-discovered. Our `index.ts` uses native Node `createRequire(import.meta.url)` on just `./runtime/ferry/pi-extension.mjs`, then calls its default factory. There is no checkout link, package-root fallback, or second SDK. There is no change to an already running Pi by the installer itself. Schedule loading separately; a fresh process avoids stale native module caches after an upgrade. Other separately configured extensions, including Telegram, keep their normal discovery/lifecycle.

**Credentials and consent are separate.** Only on a supported Pi Web instance, invoke `/ferry-connect` deliberately. Provide an explicit **file path**, not a token, to the extension's private token-file prompt. Use Ferry's show-once **AI token**; a Read only/Read and write API token is not a substitute. Keep it outside this install, the checkout, the shared profile and Telegram state (e.g. `$HOME/.ferry-pi-private/bridge.token` under a safe home). Use a separate canonical owner-only directory `0700`, single-link regular file `0600` or `0400`, and trusted non-writable ancestors; see the [private token-file instructions](../README.md#2-save-the-token-privately-on-the-connector-host). `--trust-profile-group` **does not** weaken the token reader. Don't put the value in an argument, environment variable, Pi command, log or receipt. Discovery/`/ferry-status` requires no token. Choosing to share an existing Pi session exposes its context and authorized tools to Ferry participants; a successful install or command registration does not establish Web compatibility or permission to share.

### While connected

The native `/start` panel and V2 command catalogue use the actual selected Pi session. In `/sessions`, only explicitly published, currently eligible wrappers in this activation and workspace are candidates. A Pi restart does not republish them. A confirmed `/new` gets its own persistent Web conversation. `/queue` is Ferry's queue, not every writer's queue; `/abort` and `/stop` do not cancel another Web or Telegram turn. If ownership changes or an interruption cannot be proven, the answer is withheld; review the receipt and the Pi session before sending again. Tools that have already run are not rolled back.

Only the marked Ferry turn is told to reply through Ferry; ordinary Pi and Telegram turns do not get that routing instruction. A final `<!-- ferry_button [[{Details|Give more detail}]] -->` can offer a one-shot follow-up. Existing `telegram_button` footers remain compatible without using Telegram. Text and final replies are supported; this transport does not implement Telegram’s media, voice, live previews or external tool dialogs. Send `/compact` in **Pi Web** while idle, not from Ferry: the stock SDK does not offer an atomic remote compaction against other writers. Do not publish a session shared with another audience if those participants should not see its activity.

## 3. Reverse or upgrade deliberately

Stop the Ferry activation explicitly (`/ferry-disconnect` if connected) and coordinate Pi process lifetimes first. Deleting files is not a live disconnect. Using the **original retained** `PIN`:

```bash
node "$INSTALLER" check  --agent-dir "$AGENT_DIR" --expect "$PIN" "${GROUP[@]}"
node "$INSTALLER" remove --agent-dir "$AGENT_DIR" --expect "$PIN" "${GROUP[@]}"
```

`remove` verifies the **entire** sibling before unlinking any file. Missing, modified, symlinked, multiply linked or unknown files/directories cause refusal; a fresh `inspect` is not a way to bless local edits. Only exact receipt files and their empty directories are removed. No recursive removal of an agent directory, extension parent or sibling. Tokens, settings, Telegram state and independent sessions are not installer-owned. `check` and `remove` need a trusted copy of this installer, not the original source path or a rebuilt runtime. For an upgrade, remove the old unmodified snapshot with its old pin, then inspect and install the new revision with its new pin.

## What the digest covers (and does not)

`sha256` is SHA-256 of the exact UTF-8 `ferry-install.json` bytes: versioned format and sorted `[relativePath, SHA-256(file bytes)]` pairs, serialized as compact JSON plus LF. The receipt isn't recursively in its own inventory. [`install.mjs`](../integrations/pi-ferry/install.mjs) is the explicit source allowlist. The snapshot includes:

- The Pi `index.ts`, live Ferry factory, turn/session, transport, worker, control and view modules; five `host/` adapters; transitive compiled `dist/lib/` helpers; MIT license and connector notice.
- The ESM-only tree and license of `@sinclair/typebox` 0.34.49, needed by helper imports, checked against the installer's pinned subtree hash. Only that dependency is copied, with a private ESM export manifest. No copied Pi SDK, Web package, npm executable, broad `node_modules/`, native addon, Telegram service/entrypoint, skills, profile data or token. This is a **live-extension** runtime, not a standalone CLI or a Telegram distribution.

Some compiled helper modules have Telegram names because Ferry reuses their logic; no installed Telegram extension, patch, configuration or state is an input. Optional branches for starting the Telegram service or an isolated SDK worker are not furnished with their entrypoints/dependencies.

The pin is a local byte comparison, **not** a signature, upstream provenance proof, runtime sandbox, ongoing tamper monitor or validation of Pi Web's external SDK/build, token grants, transport or model. It doesn't cover the installer itself, Node, filesystem metadata/ACLs, other extensions or the contents of the profile outside `pi-ferry`. `check` verifies the stated ownership/mode/link rules separately. Pi runs extensions with its own privileges; trust the installer, checkout and profile writers before running any code.

**Offline verification:** `node --test ferry/test/pi-install.test.mjs` exercises stock Pi discovery on a disposable profile with a sentinel Telegram sibling, an unrecognized bare `index.mjs`, a moved-away checkout and no network/token. It also imports the live adapter's lazy modules from the snapshot without opening a real Web session; discovery alone would not catch missing helper dependencies.
