// Disposable loopback-only OpenAI SSE fixture, no backend, no credentials or persistence.
import http from 'node:http';
import { pathToFileURL } from 'node:url';

export const firstAnswer = 'Done.\n<!-- telegram_button [[{Details|Show details}{Shorter|Make it shorter}]] -->';
export const textOf = m => Array.isArray(m.content) ? m.content.map(b => b.text).join('') : m.content;
export async function startModel({ record = true } = {}) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions' || req.headers.authorization) { res.writeHead(403).end(); return; }
    let body = '';
    for await (const data of req) {
      if ((body += data).length > 2 * 1024 * 1024) { res.writeHead(413).end(); return; }
    }
    let input;
    try { input = JSON.parse(body); } catch { res.writeHead(400).end(); return; }
    if (input.model !== 'fixture' || input.stream !== true || !Array.isArray(input.messages) || input.tools?.length) { res.writeHead(400).end(); return; }
    if (record) calls.push(input);
    const text = textOf(input.messages.at(-1));
    if (text === 'fixture:redirect') { res.writeHead(307, { Location: '/redirect-not-allowed' }).end(); return; }
    if (text === 'fixture:unavailable') { res.writeHead(503).end(); return; }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const chunk = (delta, finish_reason) => 'data: ' + JSON.stringify({ id: 'fixture-turn', model: 'fixture', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
    res.write(chunk({ role: 'assistant', reasoning_content: 'fixture-hidden-reasoning' }, null));
    if (text === 'fixture:hold') return; // Until abort/close, for control tests.
    const answer = text === 'fixture:offer-stop-string' ? 'Example.\n<!-- telegram_button [[{Literal slash|/stop}]] -->' :
      text === 'Make it shorter' ? 'Short answer.' : text === 'Show details' ? 'Detailed answer.' : firstAnswer;
    res.end(chunk({ content: answer }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n');
  });
  await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
  return { calls, origin: `http://127.0.0.1:${server.address().port}`, close() { server.closeAllConnections(); return new Promise(ok => server.close(ok)); } };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fixture = await startModel({ record: false }); console.log(fixture.origin);
  process.once('SIGINT', () => fixture.close()); process.once('SIGTERM', () => fixture.close());
}
