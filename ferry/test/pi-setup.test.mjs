import assert from 'node:assert/strict';
import test from 'node:test';
import { chmod, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setup } from '../../integrations/pi-ferry/setup.mjs';

test('guided install: group trust and final install are separate opt-ins, and the printed pin matches the checked receipt', async t => {
  const root = await mkdtemp(join(tmpdir(),'ferry-guided-')); t.after(() => rm(root,{recursive:true,force:true}));
  await chmod(root,0o775);
  const target = join(root,'extensions/pi-ferry'), questions = [], messages = [];
  const run = answers => setup(root,{ ask: async q => { questions.push(q); return answers.shift(); }, print: s => messages.push(s) });
  assert.equal(await run([false]),false); assert.equal(questions.length,1); await assert.rejects(stat(target),{code:'ENOENT'});
  assert.equal(await run([true,false]),false); assert.equal(questions.length,3); await assert.rejects(stat(target),{code:'ENOENT'});
  assert.equal(await run([true,true]),true); const receipt = await readFile(join(target,'ferry-install.json'));
  const {createHash} = await import('node:crypto'); const pin = createHash('sha256').update(receipt).digest('hex');
  assert.ok(messages.at(-1).includes(pin)); assert.equal((await stat(target)).mode & 0o777,0o700);
  await assert.rejects(run([true,true]),/already exists/);
});
