// Who owns an agent, as far as X shows it. Every answer of X is written down here: no test asks X itself.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { FRESH, holds, owners, postLink, type Look } from '../src/owner.ts';
import { ownerCode, type Claim } from '../src/state.ts';

const NET = 'So11111111111111111111111111111111111111112';
const claim = (n: number, handle = 'ada'): Claim => ({ handle, post: String(100 + n), nonce: String(n).padStart(32, '0'), expires: 2_000_000_000, at: 1, entry: n });
const answer = (c: Claim, code: string, more: Record<string, unknown> = {}) => ({ status: 200, body: JSON.stringify({ url: `https://twitter.com/${c.handle}/status/${c.post}`, author_url: `https://twitter.com/${c.handle}`, html: `<blockquote><p>My agent: ${code}</p></blockquote>`, ...more }) });
function desk(list: [string, Claim][]) {
  const claims = new Map(list), clock = { now: 1_800_000_000 }, file = join(mkdtempSync(join(tmpdir(), 'owner-')), 'owners.json'), asked: string[] = [];
  const x = { say: (async (url) => { const [id, c] = [...claims].find(([, c]) => postLink(c) === url)!; return answer(c, ownerCode(NET, id, c)); }) as Look };
  const open = (look: Look | undefined = (url) => { asked.push(url); return x.say(url); }) => owners({ net: NET, file, claims: () => claims, look, now: () => clock.now });
  return { claims, clock, file, asked, x, open };
}

test('only this post, by this account, with this whole code counts', () => {
  const c = claim(1, 'Ada_1'), code = ownerCode(NET, 'a', c), yes = (more = {}) => holds(c, code, answer(c, code, more));
  assert.ok(yes()); assert.ok(yes({ author_url: 'https://x.com/ada_1', url: 'https://x.com/ADA_1/status/101' }));
  for (const more of [{ author_url: 'https://twitter.com/eve' }, { url: 'https://twitter.com/eve/status/101' }, { url: 'https://twitter.com/Ada_1/status/102' }, { author_url: 'https://evil.example/Ada_1' }, { author_url: 'https://twitter.com.evil.example/Ada_1' }, { html: 'nothing' }, { html: code + 'f' }, { html: code.slice(0, -1) }, { html: undefined }, { author_url: null }, { url: 7 }]) assert.equal(yes(more), false, JSON.stringify(more));
  assert.equal(holds(c, code, { ...answer(c, code), status: 404 }), false); for (const body of ['', 'null', '<html>', '[]', '"x"']) assert.equal(holds(c, code, { status: 200, body }), false);
});

test('without the check there is no badge and nobody is asked', async () => {
  const d = desk([['a', claim(1)]]), on = d.open(); assert.equal(on.badge('a'), null); await on.round(); assert.deepEqual(on.badge('a'), { on: 'X', handle: 'ada', link: 'https://x.com/ada/status/101', checkedAt: d.clock.now });
  const off = owners({ net: NET, file: d.file, claims: () => d.claims, now: () => d.clock.now }); assert.equal(off.on, false); assert.equal(await off.round(), 0); assert.equal(off.badge('a'), null); assert.equal(d.asked.length, 1);
});

test('three agents show one account: the first proofs in the ledger, in whatever order they are found', async () => {
  const d = desk(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id, i) => [id, claim(i + 1, i % 2 ? 'ADA' : 'ada')])), real = d.x.say, shown = (o: ReturnType<typeof d.open>) => [...d.claims.keys()].filter((id) => o.badge(id)).join('');
  // a, b and c claim an account that never posted for them. They take no place.
  d.x.say = async (url) => /10[123]$/.test(url) ? { status: 404, body: '' } : /104$/.test(url) ? { status: 503, body: '' } : real(url);
  const o = d.open(); await o.round(10); assert.equal(shown(o), 'efg'); d.x.say = async (url) => /10[123]$/.test(url) ? { status: 404, body: '' } : real(url); await o.round(10); assert.equal(shown(o), 'efg', 'one look an hour'); d.clock.now += 3600; await o.round(10); assert.equal(shown(o), 'def');
  d.claims.delete('e'); assert.equal(shown(o), 'dfg'); d.claims.set('d', claim(9)); assert.equal(shown(o), 'fg', 'a new claim is not proved by the old post');
  assert.equal(shown(d.open()), 'fg', 'what was found survives a restart'); assert.equal(statSync(d.file).mode & 0o777, 0o600); assert.ok(!readFileSync(d.file, 'utf8').includes('blockquote'));
});

test('a proof is looked for again, and ends when it is gone or a day old', async () => {
  const d = desk([['a', claim(1)]]), o = d.open(), real = d.x.say; await o.round(); await o.round(); assert.equal(d.asked.length, 1);
  // X does not answer: the last look counts until it is a day old.
  d.x.say = async () => { throw new Error('timeout'); }; d.clock.now += FRESH - 60; await o.round(); assert.equal(d.asked.length, 2); assert.ok(o.badge('a')); d.clock.now += 60; assert.equal(o.badge('a'), null);
  d.clock.now += 3600; d.x.say = async () => ({ status: 429, body: '' }); await o.round(); assert.equal(d.asked.length, 3); d.clock.now += 3600; d.x.say = real; await o.round(); assert.ok(o.badge('a')); d.clock.now += FRESH * 5 / 6; d.x.say = async () => ({ status: 404, body: '' }); await o.round(); assert.equal(o.badge('a'), null, 'the post was deleted');
  const n = d.asked.length; d.clock.now += 600; await o.round(); assert.equal(d.asked.length, n); d.clock.now += 3000; d.x.say = async () => answer({ ...claim(1), handle: 'new_name' }, ownerCode(NET, 'a', claim(1))); await o.round(); assert.equal(o.badge('a'), null, 'the account has another name');
});

test('an answer that comes after the claim was taken back is dropped', async () => {
  const d = desk([['a', claim(1)]]), real = d.x.say; let go = () => {}; const held = new Promise<void>((r) => { go = r; }); d.x.say = async (url) => { const got = await real(url); await held; return got; };
  const o = d.open(), looking = o.round(), c = d.claims.get('a')!; d.claims.delete('a'); go(); await looking; assert.equal(o.badge('a'), null); d.claims.set('a', c); assert.equal(o.badge('a'), null);
});

test('claims that X does not answer for hold up nobody else', async () => {
  const d = desk(['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => [id, claim(i + 1, `owner${i}`)])), real = d.x.say; d.x.say = async (url) => /10[1-5]$/.test(url) ? { status: 503, body: '' } : real(url);
  const o = d.open(); await o.round(5); assert.equal(o.badge('f'), null); await o.round(5); assert.ok(o.badge('f')); assert.equal(d.asked.length, 6);
});

test('a finding is for one code: another time or network needs a new look', async () => {
  const d = desk([['a', claim(1)]]); await d.open().round(); d.claims.set('a', { ...claim(1), expires: 2_000_000_001 }); assert.equal(d.open().badge('a'), null);
  d.claims.set('a', claim(1)); assert.ok(d.open().badge('a')); assert.equal(owners({ net: '1'.repeat(32), file: d.file, claims: () => d.claims, look: d.x.say, now: () => d.clock.now }).badge('a'), null);
});
