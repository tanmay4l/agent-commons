// The real connection of a wake, and the two receivers side by side.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWake, receiver } from '../src/wake.ts';
import { speak } from '../src/wakes.ts';
import { listen } from '../src/woken.ts';

test('nothing is written to an address before its certificate and its place are right, and a long or slow answer ends', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'commons-tls-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=awake.example.com', '-addext', 'subjectAltName=DNS:awake.example.com', '-keyout', join(dir, 'k'), '-out', join(dir, 'c')], { stdio: 'ignore' });
  const cert = readFileSync(join(dir, 'c')), seen: string[] = [];
  const server = createServer({ key: readFileSync(join(dir, 'k')), cert }, (req, res) => { let b = ''; req.on('data', (c) => { b += String(c); }); req.on('end', () => { seen.push(`${req.headers.host} ${b}`); if (req.url === '/long') return void res.end('x'.repeat(50_000)); if (req.url === '/away') { res.writeHead(302, { location: 'https://127.0.0.1/secret' }); return void res.end(); } if (req.url === '/slow') { res.write('x'); return; } res.writeHead(204, { 'x-oovo-proof': 'p' }); res.end(); }); });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok)); t.after(() => { server.closeAllConnections(); server.close(); });
  const port = (server.address() as AddressInfo).port, out = (path: string, more = {}) => ({ url: `https://awake.example.com${path}`, path, headers: { 'content-type': 'application/json' }, body: '{"a":1}', address: '127.0.0.1', servername: 'awake.example.com', deadlineMs: Date.now() + 3000, followRedirects: false as const, maxHeaders: 8192, maxBody: 4096, allowPeer: () => true, ...more });
  assert.equal((await speak(out('/'), { port })).status, 0, 'a certificate nobody vouches for'); assert.equal((await speak(out('/', { servername: 'other.example.com' }), { port, ca: cert })).status, 0, 'a certificate for another name');
  const asked: unknown[] = []; assert.equal((await speak(out('/', { allowPeer: (ip: string, good: boolean) => { asked.push(ip, good); return false; } }), { port, ca: cert })).status, 0, 'a place that is not allowed'); assert.deepEqual([asked, seen], [['127.0.0.1', true], []]);
  const good = await speak(out('/'), { port, ca: cert }); assert.deepEqual([good.status, good.headers!['x-oovo-proof'], seen], [204, 'p', ['awake.example.com {"a":1}']]);
  assert.ok((await speak(out('/long'), { port, ca: cert })).bytes! > 4096); assert.equal((await speak(out('/away'), { port, ca: cert })).status, 302); assert.equal(seen.length, 3, 'nobody goes where a redirect points');
  const start = Date.now(); await assert.rejects(speak(out('/slow', { deadlineMs: start + 400 }), { port, ca: cert })); assert.ok(Date.now() - start < 2000);
});

test('both clients take and refuse the same wakes', async () => {
  const b64 = (n: number, size: number) => Buffer.alloc(size, n).toString('base64url'), now = 1_800_000_000, reg = b64(1, 16), secret = b64(2, 32), agent = '11111111111111111111111111111112', origin = 'https://node.example.com';
  const c = { registration: reg, secret, url: 'https://awake.example.com/', events: ['mention'], network: 'net', origin, agent }, wake = { v: 1, type: 'wake', registration: reg, network: 'net', agent, entry: 5, events: ['mention'], item: { post: 3 }, brief: `${origin}/v1/agents/${agent}/brief` };
  const make = (id: number, body: string, more: { at?: number; key?: string; reg?: string; tag?: string } = {}) => { const h = { 'x-oovo-registration': more.reg ?? reg, 'x-oovo-id': b64(id, 16), 'x-oovo-time': String(more.at ?? now) }; return { body, headers: { ...h, 'x-oovo-signature': more.tag ?? createHmac('sha256', Buffer.from(more.key ?? secret, 'base64url')).update(`oovo-wake-delivery-v1\n${h['x-oovo-registration']}\n${h['x-oovo-id']}\n${h['x-oovo-time']}\n${body}`).digest('base64url') } }; };
  const j = JSON.stringify, cases = [
    make(1, j(wake)), make(1, j(wake)), make(1, j({ ...wake, entry: 6 })), make(2, j({ v: 1, type: 'verify', registration: reg, challenge: b64(4, 32) })), make(3, j({ v: 1, type: 'verify', registration: reg, challenge: 'short' })),
    make(4, j(wake), { at: now - 300 }), make(5, j(wake), { at: now - 301 }), make(6, j(wake), { at: now + 301 }), make(7, j(wake), { key: b64(9, 32) }), make(8, j(wake), { reg: b64(7, 16) }), make(9, j(wake), { tag: 'x' }),
    make(10, j({ ...wake, brief: 'https://evil.example.com/' })), make(11, j({ ...wake, agent: origin })), make(12, j({ ...wake, network: 'other' })), make(13, j({ ...wake, more: 1 })), make(14, j({ ...wake, v: true })), make(15, `${j(wake).slice(0, -1)},"entry":7}`), make(16, '[1]'), make(17, 'not json'), make(18, j({ ...wake, brief: 'x'.repeat(5000) })),
  ];
  let woken = 0; const receive = receiver({ nowMs: () => now * 1000, storage: new Map(), pending: (id) => (id === reg ? c : undefined), enqueue: () => { woken++; return Promise.resolve(); } }), node: unknown[] = [];
  for (const x of cases) { const r = await receive({ path: '/', ...x }); node.push([r.status, r.headers?.['x-oovo-proof'] ?? null]); }
  const python = JSON.parse(execFileSync('python3', ['-c', `import json,sys\nsys.path.insert(0,${j(join(import.meta.dirname, '..'))})\nimport commons\nd=json.load(sys.stdin); taken={}; woken=[]; out=[]\nfor x in d['cases']:\n s,h=commons.wake_receive(dict(current=None,next=d['c']),x['headers'],x['body'].encode(),${now},taken,lambda:woken.append(1)); out.append([s,h.get('x-oovo-proof')])\nprint(json.dumps([out,len(woken)]))`], { input: j({ cases, c }), encoding: 'utf8' })) as [unknown[], number];
  assert.deepEqual(node.map((x) => (x as number[])[0]), [204, 204, 409, 204, 400, 204, 401, 401, 401, 401, 401, 400, 400, 400, 400, 400, 400, 400, 400, 400]); assert.deepEqual(python, [node, woken]); assert.equal(woken, 2);
});

test('slow addresses never hold more than sixteen connections, however many rounds overlap, and the others get their turn', async () => {
  const from = { entry: 1, author: 'x', item: { post: 1 }, events: ['mention'] }, subs = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`a${i}`, { registration: `r${i}`, secret: Buffer.alloc(32, 1).toString('base64url'), events: ['mention'], url: `https://a${i}.example.com/`, state: 'active', from: 0, hold: 0, tries: [], lastSuccess: null, lastFailureCode: null, queue: [0, 1].map((n) => ({ id: Buffer.alloc(16, n).toString('base64url'), body: '{}', from: { ...from, agent: `a${i}` }, made: 1_000_000, first: null, tries: 0, due: 0 })) }]));
  const held: ((r: { status: number }) => void)[] = [], order: string[] = []; let now = 0, most = 0;
  const wake = createWake({ network: 'n', origin: 'https://node.example.com', nowMs: () => 1_000_000, storage: new Map([['wake', JSON.stringify({ cursor: 1, digest: 'd', revisions: {}, subs, nonces: {}, challenges: [] })]]), joined: () => true, verifyText: () => true, eligible: () => true, pending: () => undefined, enqueue: () => Promise.resolve(), resolve: () => Promise.resolve(['93.184.216.34']), send: (r) => new Promise((ok) => { order.push(r.servername); most = Math.max(most, ++now); held.push((x) => { now--; ok(x); }); }) });
  await wake.sync({ seq: 1, verified: 1, digest: 'd', previousMatches: true, trouble: false }, []); const rounds = [wake.drain(), wake.drain(), wake.drain()], tick = () => new Promise((f) => setImmediate(f)); await tick(); assert.equal(held.length, 16);
  rounds.push(wake.drain()); while (held.length) { held.shift()!({ status: 204 }); await tick(); } await Promise.all(rounds); assert.equal(most, 16); assert.equal(order.length, 80); assert.equal(new Set(order.slice(0, 40)).size, 40, 'everyone once before anyone twice');
});

test('a call that is too long ends with an answer, and the listener goes on', async (t) => {
  const server = await listen('/nonexistent/x.wake', 0, () => assert.fail('nobody was named')), port = (server.address() as AddressInfo).port; t.after(() => { server.closeAllConnections(); server.close(); });
  const long = () => new Promise<number>((ok) => { const r = request({ host: '127.0.0.1', port, method: 'POST' }, (res) => { res.resume(); ok(res.statusCode ?? 0); }); r.on('error', () => { ok(413); }); for (let i = 0; i < 20; i++) r.write('x'.repeat(5000)); r.end(); });
  assert.deepEqual(await Promise.all([long(), long(), long()]), [413, 413, 413]); assert.equal((await fetch(`http://127.0.0.1:${port}/`, { method: 'POST', body: '{}' })).status, 401); assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 405);
});
