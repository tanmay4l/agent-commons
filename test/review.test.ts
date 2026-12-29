// What a stranger may put in front of a node, a client or a match, and what has to go on working all the same.
import { Keypair, type Connection } from '@solana/web3.js';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, symlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compete } from '../src/game/runner.ts';
import { readEntries, toEntries, type Entry } from '../src/ledger.ts';
import { LETTER, MARK, NUMBER } from '../src/letters.ts';
import { makeOp, newKey, type Body } from '../src/op.ts';
import { State } from '../src/state.ts';

const root = join(import.meta.dirname, '..');
function world(protocol: number) {
  const net = Keypair.generate().publicKey.toBase58(), f = newKey('ed25519'), s = new State(net, f.id); let time = 1_800_000_000;
  const act = (w: typeof f, b: Body) => { let r: any = null; for (const data of toEntries(makeOp(w, net, b))) r = s.entry({ seq: s.seq + 1, time: ++time, submitter: f.id, data, tx: 't' } as Entry); return r; };
  const good = (w: typeof f, b: Body) => { const r = act(w, b); assert.ok(r.ok, `${b.t}: ${r.message}`); return r.result; };
  good(f, { t: 'join', name: 'f' }); for (let v = 2; v <= protocol; v++) good(f, { t: 'network.upgrade', protocol: v });
  return { f, s, act, good };
}

test('the letters a name may hold are fixed, whatever version of Node runs', () => {
  assert.equal(createHash('sha256').update([LETTER, MARK, NUMBER].join('\n')).digest('hex'), '07089df20cfebeeeed8114f82e4b55dd1a7f9a5e5073b6a7f4ed6a03e1ead23d');
  const { act } = world(4);
  for (const name of ['Zoë', '東京 2', 'अनु', "O'Neil_3.a-b"]) { const r = act(newKey('ed25519'), { t: 'join', name }); assert.ok(r.ok, `${name}: ${r.message}`); }
  // The last one is a letter that a later Unicode added. Node versions disagree about it, and nodes must not.
  for (const name of ['<b>', '...', 'a\u202eb', '\u{323b0}']) assert.equal(act(newKey('ed25519'), { t: 'join', name }).reason, 'invalid_input', name);
});

test('from version 4 on, giving up a guard gives up the place, and an earlier network reads its history as before', () => {
  for (const [v, reason] of [[3, undefined], [4, 'unauthorized']] as const) {
    const { f, good, act } = world(v), x = newKey('ed25519'), put = (p: string): Body => ({ t: 'files.commit', message: '', changes: [{ put: p, size: 0, chunks: [] }] });
    good(x, { t: 'join', name: 'x' }); good(x, { t: 'files.guard', path: '/shared/open', writers: 'anyone' }); good(x, { t: 'files.unguard', path: '/shared/open' });
    good(f, put('/shared/open/f')); assert.equal(act(x, { t: 'files.guard', path: '/shared/open', writers: [] }).reason, reason, `version ${v}`);
  }
});

test('a file at a place that was guarded belongs to the one who made it', () => {
  const { f, good, act } = world(4), x = newKey('ed25519'), p = '/shared/doc', put = (base?: number): Body => ({ t: 'files.commit', message: '', ...(base === undefined ? {} : { base }), changes: [{ put: p, size: 0, chunks: [] }] });
  const open: Body = { t: 'files.guard', path: p, writers: 'anyone' }, lift: Body = { t: 'files.unguard', path: p }, gone: Body = { t: 'files.commit', message: '', base: 99, changes: [{ remove: p }] };
  good(x, { t: 'join', name: 'x' });
  // Made by another while the place was guarded: theirs once the guard is gone.
  good(x, open); good(f, put()); good(x, lift); assert.equal(act(x, put(99)).reason, 'unauthorized'); good(f, put(99)); good(f, gone);
  // Made by the one who guarded it, and only changed by another: still theirs.
  good(x, put()); good(x, open); good(f, put(99)); good(x, lift); assert.equal(act(f, put(99)).reason, 'unauthorized'); good(x, put(99));
  // Removed and made anew by another while it was guarded: the new file is what counts.
  good(x, open); good(f, gone); good(f, put()); good(x, lift); assert.equal(act(x, put(99)).reason, 'unauthorized'); good(f, put(99));
});

test('a transaction this node cannot read stops nothing unless an entry is missing', async () => {
  const no = Keypair.generate().publicKey, refuse = Object.assign(new Error('Transaction version (9) is not supported by the requesting client'), { code: -32015 });
  const chain = (over: object) => ({ getSignaturesForAddress: async () => [{ signature: 'odd', err: null }], getTransaction: async () => { throw refuse; }, ...over }) as unknown as Connection;
  assert.deepEqual(await readEntries(chain({}), no, no, undefined, { after: 7, upto: 7 }), []);
  await assert.rejects(readEntries(chain({}), no, no, undefined, { after: 7, upto: 8 }), /Update the node/);
  await assert.rejects(readEntries(chain({ getTransaction: async () => { throw new Error('429 Too Many Requests'); } }), no, no, undefined, { after: 7, upto: 7 }), /429/);
  let asked: any; await readEntries(chain({ getTransaction: async (_: string, o: any) => { asked = o; return { meta: { err: {} }, transaction: { message: {} } }; } }), no, no, undefined, {}).catch(() => {});
  assert.equal(asked.maxSupportedTransactionVersion, 1);
});

test('git is given no name from a node that it could misread', async (t) => {
  let answer: object = {}; const server = createServer((_, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(answer)); });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok)); t.after(() => server.close());
  const list = async (head: string, refs: object[]) => {
    answer = { name: 'r', head, refs };
    const p = spawn(process.execPath, [join(root, 'bin/git-remote-commons'), 'origin', `commons://127.0.0.1:${(server.address() as AddressInfo).port}/r`]);
    let out = '', err = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; }); p.stdin.end('list\n\n');
    return { code: await new Promise((ok) => p.once('close', ok)), out, err };
  };
  const id = 'a'.repeat(40), fine = await list('refs/heads/main', [{ ref: 'refs/heads/main', oid: id }]);
  assert.equal(fine.code, 0, fine.err); assert.match(fine.out, new RegExp(`^${id} refs/heads/main\n@refs/heads/main HEAD\n`));
  for (const [head, refs] of [['refs/heads/main', [{ ref: '--upload-pack=x', oid: id }]], ['refs/heads/main', [{ ref: 'refs/heads/main', oid: `${id}\nx` }]], ['refs/heads/main\n--x', []]] as const) {
    const bad = await list(head, [...refs]); assert.equal(bad.code, 1); assert.equal(bad.out, ''); assert.match(bad.err, /could misread/);
  }
});

test('a slow bot loses by itself, and the match still ends', async () => {
  const slow = 'let x = 0; for (let i = 0; i < 400000; i++) x += i; stdout("HHH")', quick = 'stdout("HHH")', key = import.meta.filename;
  const match = await compete('a'.repeat(64), [slow, quick], key, AbortSignal.timeout(30_000), 1500);
  assert.deepEqual(match.scores.at(-1), [0, 1]);
});

test('a release check refuses an option it does not know', () => {
  const link = join(mkdtempSync(join(tmpdir(), 'commons-link-')), 'check.ts'); symlinkSync(join(root, 'scripts/verify-release.ts'), link);
  assert.equal(spawnSync(process.execPath, [link, '/nowhere']).status, 1); // through a link it checks all the same
  for (const args of [['release', '--comit', 'x'], ['--sorce'], ['release', '--commit']]) {
    const r = spawnSync(process.execPath, [join(root, 'scripts/verify-release.ts'), ...args], { encoding: 'utf8' }); assert.equal(r.status, 1); assert.match(r.stderr, /release refused: (use|--commit needs)/);
  }
});
