// Load this instead of the package extension in each service-managed Web session.
import { fileURLToPath } from 'node:url';
import { GATEWAY_KEY } from './core.mjs';
export function discoverBridgeSkill(pi) {
  pi.on('resources_discover', () => ({ skillPaths: [fileURLToPath(new URL('../dist/skills/telegram-bridge', import.meta.url))] }));
}
export default function serviceClient(pi) {
  discoverBridgeSkill(pi);
  const gateway = globalThis[GATEWAY_KEY];
  pi.registerCommand('telegram-status', {
    description: 'Inspect the service-owned Telegram bridge',
    async handler(args, ctx) { ctx.ui.notify(gateway ? await gateway.diagnostics(args.includes('--debug')) : 'Telegram service unavailable.', 'info'); },
  });
  if (!gateway) return; // Never start a competing receiver on a failed or late service boot.
  let release;
  pi.on('session_start', (_event, ctx) => { release?.(); release = gateway.register(pi, ctx, { statusRegistered: true }); });
  pi.on('session_shutdown', () => { release?.(); release = undefined; });
  for (const event of gateway.forwardedEvents) pi.on(event, (data, ctx) => gateway.forward(ctx.sessionManager.getSessionId(), data, ctx, pi));
}
