// Offline help for the explicit Ferry connector; no profile, SDK or network imports.
export const usage = `Pi for Ferry — standalone local connector

1. In a joined Ferry browser, open Settings → Integrations → AI compatibility.
   Turn it on and choose Generate AI token. Confirm with your existing local app
   password if a local lock is set. The AI token is shown only once. Save it in
   an owner-only file (0600 or 0400) inside a private directory (0700).
   Manage API tokens is for other integrations. Its ordinary API tokens
   (Read only or Read and write) cannot replace an AI token.
2. Have your local streaming OpenAI-compatible model server running. From the
   pi-ferry checkout, substitute the actual ports, absolute file path and model ID:

   node ferry/connect.mjs --ferry-origin http://127.0.0.1:42817 \\
     --token-file /absolute/private/path/bridge.token \\
     --model-origin http://127.0.0.1:8081 --model-id YOUR_LOCAL_MODEL_ID

   Pass the file path, never the token value. Both origins must be literal HTTP
   loopback on different ports. Repeat --model-id for up to 16 distinct models
   on that endpoint (first is default). Repeat --reasoning-model-id only for
   listed models that support reasoning levels.
3. Open the managed Agent timeline. Wait for Connector online, then send /start
   for the panel or /help for all 16 commands. In standalone mode /sessions
   lists only this worker's in-memory sessions. /compact asks for confirmation
   before summarizing context. Prompts and replies are shared Ferry history.
4. Ctrl-C stops the worker; closing the browser does not. Use Settings →
   Integrations → Manage AI token on the issuing device to regenerate or revoke it.

No Telegram account, bot or receiver is required. See ferry/README.md for the
command reference, credential file requirements, diagnostics and recovery.
`;
