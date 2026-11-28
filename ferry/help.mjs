// Offline help for the explicit Ferry connector; no profile, SDK or network imports.
export const usage = `Pi for Ferry — local connector

From the pi-ferry checkout:
  node ferry/connect.mjs --ferry-origin http://127.0.0.1:8080 \\
    --token-file /absolute/private/path/bridge.token \\
    --model-origin http://127.0.0.1:8081 --model-id YOUR_LOCAL_MODEL_ID

1. Join Ferry in a browser. In Settings → AI integrations, copy your device ID.
   Add this ID to FERRY_AI_OPERATOR_DEVICE_IDS on Ferry Server, then restart that server.
2. Turn on Enable local AI. In Settings → Integrations → Manage tokens, issue
   an AI bridge token for the managed timeline. Keep it in an owner-only file
   (0600) inside a private directory (0700). Never pass the token itself in argv.
3. Start your local OpenAI-compatible streaming model server separately.
   Replace both example ports and the model ID above with your actual listeners.
   Both HTTP origins must use literal loopback and be distinct.
4. Run one connector in the foreground. Open the Agent timeline in Ferry;
   wait for Connector online. Type /start for the panel, or type an ordinary message.
   Use Ctrl-C to stop the connector. Closing a browser does not stop it.

No Telegram account, bot, chat ID, or Telegram receiver is required.
Read ferry/README.md for provisioning, command behavior, privacy, and recovery.
`;
