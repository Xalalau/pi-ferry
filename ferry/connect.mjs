// Explicit standalone entrypoint only. Zones: Ferry worker bootstrap (POSIX).
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';
import { bridgeTransport, localOrigin, modelOptions, readBridgeToken } from './local.mjs';

// Report only fixed stage names. Parser, filesystem, provider and HTTP errors can carry private data.
let stage = 'configuration (required flags, loopback origins, private token file)';
async function main() {
  if (process.argv.length === 3 && ['-h', '--help'].includes(process.argv[2])) {
    console.log((await import('./help.mjs')).usage); return;
  }
  if (process.execArgv.length || process.env.NODE_OPTIONS || process.env.NODE_DEBUG || process.env.NODE_DEBUG_NATIVE) throw new Error('Use a clean Node invocation.');
  const { values } = parseArgs({ options: {
    'ferry-origin': { type: 'string' }, 'token-file': { type: 'string' }, 'model-origin': { type: 'string' },
    'model-id': { type: 'string', multiple: true }, 'reasoning-model-id': { type: 'string', multiple: true },
  } });
  const origin = localOrigin(values['ferry-origin']);
  const binding = modelOptions(values['model-origin'], values['model-id'], values['reasoning-model-id']);
  if (binding.origin === origin) throw new Error('Use separate Ferry and model endpoints.');
  const token = await readBridgeToken(values['token-file']);
  const stop = new AbortController(), shutdown = () => stop.abort();
  process.once('SIGINT', shutdown); process.once('SIGTERM', shutdown);
  stage = 'isolated SDK startup (matching fork build and Pi peers required)';
  const scratch = await mkdtemp('/tmp/ferry-pi-');
  let pi;
  try {
    // This process belongs exclusively to the connector. Do not do this in a TUI/extension host.
    process.chdir(scratch);
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, { HOME: scratch, TMPDIR: scratch, PATH: '/usr/bin:/bin', PI_CODING_AGENT_DIR: scratch,
      PI_OFFLINE: '1', PI_TELEMETRY: '0', AWS_EC2_METADATA_DISABLED: 'true', OTEL_SDK_DISABLED: 'true' });
    globalThis.fetch = async () => { throw new Error('Ambient network unavailable.'); };
    const { createLocalSession } = await import('./session.mjs');
    const { runWorker } = await import('./worker.mjs');
    pi = await createLocalSession(scratch, binding);
    stage = 'poll/publication (check grant, binding and outstanding receipts before restarting)';
    await runWorker({ transport: bridgeTransport(origin, token), pi, signal: stop.signal });
  } finally {
    pi?.close(); process.chdir('/'); await rm(scratch, { recursive: true, force: true });
    process.off('SIGINT', shutdown); process.off('SIGTERM', shutdown);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    // Never print raw argv, token path, headers, payloads, stack traces or SDK/network errors.
    console.error(`Ferry connector stopped during ${stage}.`);
    process.exitCode = 1;
  });
}
