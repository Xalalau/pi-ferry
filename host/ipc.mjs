import net from 'node:net';
import { chmodSync, existsSync, lstatSync, unlinkSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';

export async function listenAlerts(path, alert) {
  if (existsSync(path)) {
    if (!lstatSync(path).isSocket()) throw Error('Refusing to replace a non-socket alert endpoint.');
    await new Promise((resolve, reject) => {
      const probe = net.createConnection(path);
      probe.setTimeout(1000);
      probe.once('connect', () => { probe.destroy(); reject(Error('Another Telegram alert receiver is active.')); });
      probe.once('timeout', () => { probe.destroy(); reject(Error('Alert endpoint liveness is unknown.')); });
      probe.once('error', error => {
        if (['ECONNREFUSED', 'ENOENT'].includes(error.code)) resolve(); else reject(Error('Cannot verify the previous alert endpoint.'));
      });
    });
    // No live listener exists. Never modify upstream ownership or polling locks.
    if (existsSync(path)) unlinkSync(path);
  }
  const clients = new Set();
  const server = net.createServer(socket => {
    if (clients.size >= 32) { socket.destroy(); return; }
    clients.add(socket);
    let data = '';
    let size = 0;
    let accepted = false;
    const decoder = new StringDecoder('utf8');
    socket.setTimeout(30000, () => socket.destroy());
    socket.on('close', () => clients.delete(socket));
    socket.on('error', () => {});
    socket.on('data', chunk => {
      if (accepted) return;
      size += chunk.length;
      if (size > 20000) { socket.end(JSON.stringify({ ok: false, error: 'Alert request too large.' }) + '\n'); accepted = true; return; }
      data += decoder.write(chunk);
      const end = data.indexOf('\n');
      if (end < 0) return;
      accepted = true;
      let request;
      try { request = JSON.parse(data.slice(0, end)); }
      catch { socket.end(JSON.stringify({ ok: false, error: 'Invalid alert request.' }) + '\n'); return; }
      Promise.resolve().then(() => alert(request)).then(
        value => socket.end(JSON.stringify({ ok: true, value }) + '\n'),
        error => socket.end(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : 'Alert delivery failed.' }) + '\n'),
      ).catch(() => socket.destroy());
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => { chmodSync(path, 0o600); resolve(); });
  });
  const identity = lstatSync(path);
  return async () => {
    for (const socket of clients) socket.destroy();
    await new Promise(resolve => server.close(resolve));
    if (existsSync(path) && lstatSync(path).ino === identity.ino) unlinkSync(path);
  };
}
