// Standalone, explicit-connect entrypoint for a shared profile; not a Web service client.
import { fileURLToPath } from 'node:url';
import { isRawTelegramExtensionCheckout } from '../dist/lib/skills.js';
import telegram from '../dist/pi-telegram/index.js';
import { managedLayout } from '../dist/lib/paths.js';
import { discoverBridgeSkill } from './extension.mjs';
import { GATEWAY_KEY } from './core.mjs';
export default function explicitClient(pi) {
  if (!managedLayout || globalThis[GATEWAY_KEY]) throw Error('Explicit client requires managed layout outside the service process.');
  if (!isRawTelegramExtensionCheckout(fileURLToPath(new URL('../dist/lib/skills.js', import.meta.url)))) discoverBridgeSkill(pi);
  telegram(pi);
}
