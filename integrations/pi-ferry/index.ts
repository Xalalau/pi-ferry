// Stock Pi directory entry. Zones: Pi agent, opt-in Ferry registration.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

// Native Node ESM in the installed snapshot, NOT Pi's alias resolver, the cwd,
// the package root (Telegram), or a lookup via a mutable checkout/environment.
const load = createRequire(import.meta.url);
const entry = fileURLToPath(new URL('./runtime/ferry/pi-extension.mjs', import.meta.url));
if (load.resolve(entry) !== entry) throw Error('Expected the exact installed Ferry factory.');
const { default: ferry } = load(entry);
export default function (pi: ExtensionAPI) { return ferry(pi); }
