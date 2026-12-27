import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compete, checkRecord, checked, digest, guestBox } from '../src/game/runner.ts';

// QuickJS gives a guest no file or network call at all. This checks the layer under it: the Node process that hosts the
// guests is itself boxed, so the same holds if a guest ever got out of the engine. There is no skip. Without a sandbox it fails.
test('league guest process is offline and sees no file but its own', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tideline-test-')), keys = mkdtempSync(join(tmpdir(), 'tideline-keys-'));
  const key = join(keys, 'agent.key.json'), outside = join(keys, 'outside');
  const server = createServer(c => c.end());
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(() => { server.close(); for (const d of [dir, keys]) rmSync(d, { recursive: true, force: true }); });
  writeFileSync(key, '{}'); writeFileSync(join(dir, 'tideline.js'), 'guest');
  const port = (server.address() as { port: number }).port;
  const probe = ["import fs from 'node:fs'; import net from 'node:net'",
    "const can = f => { try { f(); return true } catch { return false } }",
    "const { getQuickJS } = await import(process.argv[1]); await getQuickJS()",
    "const facts = { own: fs.readFileSync('tideline.js', 'utf8') === 'guest', key: can(() => fs.readFileSync(" + JSON.stringify(key) + ")), outside: can(() => fs.writeFileSync(" + JSON.stringify(outside) + ", 'no')) }",
    "const s = net.connect(" + port + ", '127.0.0.1'), done = network => { console.log(JSON.stringify({ ...facts, network })); process.exit(0) }",
    "s.once('connect', () => done(true)); s.once('error', () => done(false))"].join('\n');
  const [cmd, ...args] = guestBox(probe, dir, key);
  const ran = spawnSync(cmd, args, { cwd: dir, env: { HOME: dir, TMPDIR: dir }, encoding: 'utf8', timeout: 30000 });
  assert.equal(ran.status, 0, ran.stderr);
  assert.deepEqual(JSON.parse(ran.stdout), { own: true, key: false, outside: false, network: false });
  assert.ok(!existsSync(outside)); assert.equal(readFileSync(key, 'utf8'), '{}');
});

test('only the submitted code uses up the time for a move', () => {
  // A computer so slow that everything before the submitted code takes longer than a whole move.
  const dir = mkdtempSync(join(tmpdir(), 'tideline-slow-')), worker = join(import.meta.dirname, '../src/game/worker.mjs'), slow = join(dir, 'slow.mjs');
  try {
    writeFileSync(slow, `import { getQuickJS as real, shouldInterruptAfterDeadline } from ${JSON.stringify(import.meta.resolve('quickjs-emscripten'))};
export { shouldInterruptAfterDeadline }; const wait = () => { const t = Date.now(); while (Date.now() - t < 80); };
export const getQuickJS = async () => { const q = await real(); return { newContext: () => { const vm = q.newContext(), run = vm.evalCode.bind(vm); let first = true; vm.evalCode = (c) => { if (first) { first = false; wait(); } return run(c); }; return vm; } }; };`);
    const say = (code: string) => { writeFileSync(join(dir, 'tideline.js'), code); return spawnSync(process.execPath, ['--input-type=module', '-e', readFileSync(worker, 'utf8'), slow], { cwd: dir, input: '{}\n', encoding: 'utf8', timeout: 20_000 }).stdout.trim().split('\n'); };
    assert.deepEqual(say('stdout("NES")'), ['ready', 'NES']); assert.deepEqual(say('while (true);'), ['ready', '-']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('league runs offline with fresh limited contexts and checks every move', async () => {
  const valid = 'stdout(JSON.parse(stdin).turn ? "HHH" : "NNN")';
  const invalid = 'if (JSON.parse(stdin).turn === 1) stdout("xxx"); else stdout("HHH")';
  const play = (a: string, b: string) => compete('a'.repeat(64), [a, b], import.meta.filename, AbortSignal.timeout(30000));
  const record = await play(valid, valid);
  assert.deepEqual(record.scores, Array(5).fill([0, 0]));
  assert.deepEqual(record, await play(valid, valid));
  checkRecord('a'.repeat(64), record);
  const hash = digest(record);
  record.games[0].moves[0][0] = 'NNN';
  assert.throws(() => checked('a'.repeat(64), Buffer.from(JSON.stringify(record)), { blob: hash, scores: record.scores, entry: 1, signer: 'test' }), /changed/);
  for (const bad of [invalid, 'while (true) {}', 'fetch("https://example.invalid")', 'require("fs").readFileSync("agent.key.json")', 'new Uint8Array(16000000)']) {
    const lost = await play(bad, valid);
    assert.deepEqual(lost.scores, Array(5).fill([0, 1]));
    checkRecord('a'.repeat(64), lost);
  }
});
