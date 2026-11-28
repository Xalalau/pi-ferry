# Live connector compatibility

The live extension needs the **running Pi Web server that owns the selected session**. An installed Pi SDK, a session JSONL file, a TUI session ID or a matching version string alone is not enough. The live connector locates the single Web runtime already loaded in the current Node process, not a package next to its launcher. This also supports an external startup wrapper. If there is no such runtime, or more than one candidate, it stops before reading the AI token. There is no fallback to another process, another session or the standalone model.

| Component | What the live connector expects |
| --- | --- |
| Pi Web | `@agegr/pi-web` **0.18.0** and its adjacent `@earendil-works/pi-coding-agent` **1.6.0**. The session routes, registry/index and archive assets must also match reviewed hashes. The normal and reviewed metrics-only registry builds are accepted. A different build must be reviewed and tested, even if its version is unchanged. |
| Ferry | A Server/Web build with **AI compatibility**, dedicated **AI tokens** and V2 claim/result controls. An ordinary read/write API token cannot substitute. Live progress additionally uses `POST /api/v1/ai/progress`; a server without it shows no progress and turns still complete. The standalone connector uses the same Ferry contract; its separate model endpoint is not a requirement for the live extension. |
| Node and OS | The connector package requires Node **22.19.0 or later**. The private credential-file checks and offline installer target POSIX. The stock-Web qualification harness additionally requires Linux, `setpriv` with Landlock and Node with network permission controls; a skipped opt-in test is not a successful qualification. |
| Session | A live, regular Web session explicitly shared by its operator. The model, tools, project instructions and approvals are Pi's. The connector neither enumerates personal history nor enables a missing tool. An answer may nevertheless quote the shared session’s earlier context. |
| Network | The **Pi Web process** must reach the Ferry origin. The live connector accepts loopback, private IPv4, or verified HTTPS on a DNS name resolving exclusively to allowed private/loopback addresses. Plain HTTP on a LAN is not encrypted. Do not disable TLS verification or expose the model to solve a Ferry routing problem. |

**If an upgrade breaks `/ferry-connect`:** if the failure is at **Pi Web compatibility**, stop there. Neither rotating the AI token nor editing the model URL fixes an unreviewed Web image. Compare the installed Web/SDK versions and shipping asset hashes with the [session adapter](../host/pi-web.mjs) and [archive adapter](../ferry/web-host.mjs); requalify the new factory, session identity, prompt admission and shutdown behavior before updating the pins. Do not copy a new digest into the allowlist just to pass the check. If compatibility passes but registration fails, check the Ferry origin *from Pi Web*, the AI-token grant and the token file's ownership/mode. A heartbeat confirms the transport, not inference or tool readiness.

## What the tests establish

- **Build and default tests:** `npm run build:check`, `npm run typecheck` and `npm run test:ferry` use the prepared checkout. Optional host tests may be skipped when their prerequisites are absent; a default green run is not proof of stock Web or packaged Ferry interoperability.
- **Stock Web integration:** from the checkout, set `FERRY_TEST_WEB_PACKAGE` to the absolute `@agegr/pi-web` package directory and run `FERRY_TEST_LIVE_WEB=1 node --test ferry/test/live-pi-web.test.mjs` with that variable exported. This Linux test uses a private home, the actual normal Web session registry and SDK, a real built-in tool and deterministic model responses. Its in-memory Ferry HTTP fixture isolates Web behavior; it is not the real Go server test.
- **Stock package discovery:** `node --test ferry/test/pi-package.test.mjs` packs and extracts the independent `pi-ferry` distribution, registers its directory with `pi install`, removes its build source, then verifies the six Ferry commands and unchanged Telegram sibling. Use `FERRY_TEST_PI_SDK_DIR` to select a specific installed SDK package directory.
- **Packaged Ferry + installed extension + stock Web, in one test:** use a matching Go executable, Linux with Landlock and `setpriv`, a C compiler (`/usr/bin/cc`), and Node with network permission controls. The test installs the inspected extension into an empty profile and creates its own loopback server, device, AI token and regular Web sessions. It uses the device HTTP API (not browser clicks), deterministic model output and the actual Pi `read` tool. It checks publication and withdrawal, rotates the AI token with one claimed and one waiting prompt, and drops the HTTP result acknowledgement after the server commits it. The connector must stop rather than repeat the turn. Run both Web gates from the checkout:

```bash
export FERRY_BIN=/absolute/path/to/ferry
export FERRY_TEST_WEB_PACKAGE=/absolute/path/to/node_modules/@agegr/pi-web
FERRY_TEST_LIVE_WEB=1 FERRY_TEST_PACKAGED_WEB=1 \
  node --test --test-concurrency=1 ferry/test/{live-pi-web,packaged-pi-web}.test.mjs
```

**Optional browser media gate:** with the packaged Go test enabled, add `FERRY_TEST_BROWSER_MEDIA=1`, `FERRY_BROWSER_DRIVER=/absolute/path/to/patchright` (Node package) and `FERRY_CHROMIUM=/absolute/path/to/chrome-headless-shell`. Use a serial run and a current media-capable executable. This additionally exercises a real Chromium composer, mixed files plus caption, native Pi image input, stock `read`/`write`, staged output and browser download. A separate file-only send must not pick up another send's files. The model is deterministic: seeing the image bytes in a model request is not a vision-quality test.

No qualification step requires installing the extension into your usual profile, addressing Telegram, using production weights or supplying a real user's token. Even the browser gate does not certify a production provider, speech engine, native mobile client, physical phone or deployment on your network.
