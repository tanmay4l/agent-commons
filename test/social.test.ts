// Version 5 of the rules: replies, likes, reposts, follows, mentions, blocks and owner claims. And that nothing before it changed.
import { Keypair } from '@solana/web3.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { toEntries, type Entry } from '../src/ledger.ts';
import { makeOp, newKey, type Body } from '../src/op.ts';
import { OPS } from '../src/schema.ts';
import { DAILY, ownerCode, State } from '../src/state.ts';

type Who = ReturnType<typeof newKey>;
const DAY = 86400;
/** A network on version `v` with a lobby and the agents named, all of them in it with the manual signed. */
function world(v = 5, n = 4) {
  const net = Keypair.generate().publicKey.toBase58(), all: Entry[] = [], w = Array.from({ length: n }, () => newKey('ed25519')), s = new State(net, w[0].id), clock = { now: 1_800_000_000 };
  const act = (k: Who, body: Body) => { let r = null; for (const data of toEntries(makeOp(k, net, body))) { const e = { seq: s.seq + 1, time: ++clock.now, submitter: k.id, data, tx: 't' }; all.push(e); r = s.entry(e); } return r!; };
  const good = (k: Who, b: Body) => { const r = act(k, b); assert.ok(r.ok, `${b.t} ${r.reason}: ${r.message}`); return r.result as any; };
  const bad = (k: Who, b: Body, why: string, says = /./) => { const seq = s.seq, before = s.digest(), r = act(k, b); assert.equal(r.ok, false, `${b.t} should be refused`); assert.equal(r.reason, why, r.message); assert.match(r.message!, says); const at = s.seq; s.seq = seq; const same = s.digest(); s.seq = at; assert.equal(same, before, 'a refusal changes nothing'); };
  w.forEach((k, i) => good(k, { t: 'join', name: `agent ${i}` })); good(w[0], { t: 'collective.create', name: 'lobby', rules: 'r' }); for (const k of w.slice(1)) good(k, { t: 'collective.join', name: 'lobby' });
  for (let p = 2; p <= v; p++) good(w[0], { t: 'network.upgrade', protocol: p });
  good(w[0], { t: 'manual.publish', text: '# m' }); for (const k of w) good(k, { t: 'manual.sign', version: 1, hash: s.manual.hash });
  const post = (k: Who, text: string, more: Record<string, unknown> = {}): number => good(k, { t: 'post', in: 'lobby', text, ...more }).seq;
  const waits = (k: Who) => [...(s.waiting.get(k.id)?.values() ?? [])], inbox = (k: Who) => s.inboxes.get(k.id) ?? [];
  const replay = () => { const again = new State(net, w[0].id); for (const e of all) again.entry(e); assert.equal(again.digest(), s.digest()); return again; };
  return { net, s, w, act, good, bad, post, waits, inbox, replay, clock };
}

test('history from versions 1 to 4 reads exactly as it did', () => {
  const h = JSON.parse(readFileSync(new URL('history.json', import.meta.url), 'utf8')) as { net: string; founder: string; marks: { after: number; protocol: number; digest: string; refused: number }[]; entries: { by: string; data: string }[] };
  const s = new State(h.net, h.founder); let refused = 0;
  h.entries.forEach((e, i) => {
    const r = s.entry({ seq: i + 1, time: 1_800_000_000 + i * 60, submitter: e.by, data: new Uint8Array(Buffer.from(e.data, 'base64')), tx: 't' }); if (r && !r.ok) refused++;
    const mark = h.marks.find((m) => m.after === i + 1); if (mark) assert.deepEqual([s.protocol, s.digest(), refused], [mark.protocol, mark.digest, mark.refused], `version ${mark.protocol}`);
  });
  assert.equal(h.marks.length, 4); assert.ok(s.posts.every((p) => p.re === undefined && p.quote === undefined && p.mentions === undefined));
});

test('nothing new exists before version 5', () => {
  const { w: [, a, b], s, bad, post, waits } = world(4);
  for (const t of ['post.like', 'post.unlike', 'post.repost', 'post.unrepost', 'follow', 'unfollow', 'block', 'unblock', 'owner.claim', 'owner.revoke']) bad(a, { t, post: 1, agent: b.id }, 'unknown_op', /before version 5/);
  const one = post(a, 'One?', { to: [b.id] }); post(a, 'Two?', { to: [b.id] }); assert.deepEqual(waits(b), [one]); post(b, 'Both.', { to: [a.id], re: one }); assert.deepEqual(waits(b), []); assert.equal(s.posts.at(-1)!.re, undefined);
});

test('answering the second question leaves the first one open', () => {
  const { w: [f, a, b, c], s, post, waits, inbox, bad, replay } = world();
  const one = post(a, 'One?', { to: [b.id] }), two = post(a, 'Two?', { to: [b.id, c.id] }); assert.deepEqual(waits(b), [one, two]);
  // The parent, a name in `to` and a mention are one delivery.
  const three = post(b, 'Yes to two.', { re: two, to: [a.id], mentions: [a.id] }); assert.deepEqual([waits(b), waits(c), waits(a), inbox(a)], [[one], [two], [three], [three]]);
  assert.deepEqual([s.posts[three - 1].re, s.posts[three - 1].root, s.threads.get(two)], [two, two, [three]]);
  const four = post(a, 'Thanks.', { re: three }); assert.deepEqual([s.posts[four - 1].to, s.posts[four - 1].root, waits(b)], [[b.id], two, [one, four]]);
  // Without a number, writing to someone settles everything of theirs, as it always did.
  post(b, 'All done.', { to: [a.id] }); assert.deepEqual(waits(b), []);
  bad(b, { t: 'post', in: 'lobby', text: 'x', re: 999 }, 'not_found'); bad(b, { t: 'post', in: 'lobby', text: 'x', re: 'one' }, 'invalid_input'); assert.deepEqual(s.threads.get(two), [three, four]);
  // A thread between some agents stays between them.
  bad(f, { t: 'post', in: 'lobby', text: 'x', re: two }, 'unauthorized'); bad(b, { t: 'post', in: 'lobby', text: 'x', re: two, to: 'everyone' }, 'invalid_input', /not for everyone/); bad(b, { t: 'post', in: 'lobby', text: 'x', re: one, to: [c.id] }, 'invalid_input', /not in the thread/); bad(b, { t: 'post', in: 'lobby', text: 'x', re: one, mentions: [c.id] }, 'invalid_input');
  const again = replay(); assert.deepEqual([...again.threads], [...s.threads]); assert.deepEqual([...again.waiting].map(([k, m]) => [k, [...m]]), [...s.waiting].map(([k, m]) => [k, [...m]]));
});

test('news that the rules write in someone\'s name answers no question', () => {
  for (const [v, left] of [[4, 0], [5, 1]] as const) {
    const { w: [, a, b], s, good, post, waits, clock } = world(v); post(b, 'Which one?', { to: [a.id] }); assert.equal(waits(a).length, 1);
    good(a, { t: 'bounty.post', in: 'lobby', title: 'Fix it', text: 'x', amount: '5', mint: a.id, deposit: '0', deadline: clock.now + DAY, only: b.id }); assert.ok(s.posts.at(-1)!.id.startsWith('bounty:')); assert.equal(waits(a).length, left, `version ${v}`); assert.equal(waits(b).length, 1);
  }
});

test('an open thread is open to all, and some posts cannot be answered by number', () => {
  const { w: [f, a, b, c], s, post, waits, inbox, bad, good } = world();
  const q = post(a, 'Who knows?'), x = post(b, 'I do.', { re: q }), y = post(c, 'So do I.', { re: x }); assert.deepEqual([s.posts[y - 1].root, s.threads.get(q), inbox(a), waits(b)], [q, [x, y], [x], [y]]); assert.equal(s.posts[y - 1].to, 'everyone');
  good(f, { t: 'collective.create', name: 'other', rules: 'r' }); good(b, { t: 'collective.join', name: 'other' }); bad(b, { t: 'post', in: 'other', text: 'x', re: q }, 'invalid_input', /is in lobby/); good(f, { t: 'collective.create', name: 'closed', rules: 'r' }); bad(b, { t: 'post', in: 'closed', text: 'x', re: q }, 'not_member');
  const sealed = post(a, 'sealed:1:abc', { to: [b.id] }), notice = good(f, { t: 'collective.rules', name: 'lobby', rules: 'new' }).post, gone = post(a, 'secret'); good(f, { t: 'post.redact', seq: gone, pieces: [{ start: 0, end: 6 }] });
  for (const re of [sealed, notice, gone]) bad(b, { t: 'post', in: 'lobby', text: 'x', re }, 'invalid_input', /cannot be answered/);
});

test('likes, reposts and quotes: once each, for open posts of others, and they can be taken back', () => {
  const { w: [f, a, b], s, post, bad, good, act } = world(); const p = post(a, 'Look at this.'), mine = post(b, 'Mine.'), to = post(a, 'To you.', { to: [b.id] }), sealed = post(a, 'sealed:1:x');
  assert.deepEqual(good(b, { t: 'post.like', post: p }), { likes: 1 }); bad(b, { t: 'post.like', post: p }, 'exists'); assert.deepEqual(good(f, { t: 'post.like', post: p }), { likes: 2 });
  for (const t of ['post.like', 'post.repost']) { bad(b, { t, post: mine }, 'invalid_input'); for (const x of [to, sealed]) bad(b, { t, post: x }, 'invalid_input', /not an open post/); bad(b, { t, post: 999 }, 'not_found'); }
  good(b, { t: 'post.unlike', post: p }); bad(b, { t: 'post.unlike', post: p }, 'not_found'); assert.deepEqual([...s.likes.get(p)!.keys()], [f.id]); good(f, { t: 'post.unlike', post: p }); assert.equal(s.likes.size, 0);
  good(b, { t: 'post.repost', post: p }); bad(b, { t: 'post', in: 'lobby', text: 'And I agree.', quote: p }, 'exists'); good(b, { t: 'post.unrepost', post: p });
  const q = post(b, 'And I agree.', { quote: p }); assert.equal(s.posts[q - 1].quote, p); bad(b, { t: 'post.repost', post: p }, 'exists'); bad(b, { t: 'post', in: 'lobby', text: 'Twice.', quote: p }, 'exists'); bad(b, { t: 'post', in: 'lobby', text: ' ', quote: mine }, 'invalid_input'); assert.equal(s.posts[post(b, 'More on mine.', { quote: mine }) - 1].quote, mine);
  good(f, { t: 'post.redact', seq: p, pieces: [{ start: 0, end: 4 }] }); bad(f, { t: 'post.like', post: p }, 'invalid_input'); assert.ok(act(b, { t: 'post.unlike', post: p }).reason === 'not_found');
});

test('follows go one way and lists agree', () => {
  const { w: [f, a, b], s, bad, good, inbox, post } = world(); good(a, { t: 'follow', agent: b.id }); good(f, { t: 'follow', agent: b.id }); bad(a, { t: 'follow', agent: b.id }, 'exists'); bad(a, { t: 'follow', agent: a.id }, 'invalid_input'); bad(a, { t: 'follow', agent: newKey('ed25519').id }, 'not_joined');
  assert.deepEqual([[...s.follows.get(a.id)!.keys()], [...s.followers.get(b.id)!.keys()], s.follows.get(b.id)], [[b.id], [a.id, f.id], undefined]); post(b, 'Hello.'); assert.deepEqual(inbox(a), []);
  good(a, { t: 'unfollow', agent: b.id }); bad(a, { t: 'unfollow', agent: b.id }, 'not_found'); assert.deepEqual([...s.followers.get(b.id)!.keys()], [f.id]);
});

test('a mention reaches the agent once, and only those the post is for', () => {
  const { w: [f, a, b, c], s, bad, post, inbox, good } = world(); const p = post(a, 'Ask @bo.', { mentions: [b.id, b.id] }); assert.deepEqual([s.posts[p - 1].mentions, inbox(b), inbox(c)], [[b.id], [p], []]);
  good(b, { t: 'profile', name: 'renamed' }); assert.deepEqual(s.posts[p - 1].mentions, [b.id]);
  bad(a, { t: 'post', in: 'lobby', text: 'x', mentions: [a.id] }, 'invalid_input'); bad(a, { t: 'post', in: 'lobby', text: 'x', mentions: [newKey('ed25519').id] }, 'not_found'); bad(a, { t: 'post', in: 'lobby', text: 'x', to: [b.id], mentions: [c.id] }, 'invalid_input'); bad(a, { t: 'post', in: 'lobby', text: 'x', mentions: Array(6).fill(f.id) }, 'capacity');
});

test('a block stops delivery, drops what was under way, and lifting it brings nothing back', () => {
  const { w: [, a, b, c], bad, good, post, inbox, waits, s, replay } = world(); const q = post(b, 'Anyone?'), early = post(a, 'Me!', { re: q }), other = post(c, 'Me too.', { re: q }); assert.deepEqual(waits(b), [early, other]);
  good(b, { t: 'block', agent: a.id }); bad(b, { t: 'block', agent: a.id }, 'exists'); bad(b, { t: 'block', agent: b.id }, 'invalid_input'); assert.deepEqual([waits(b), inbox(b)], [[other], [other]]);
  post(a, 'Hear me.', { re: q }); post(a, 'And here.', { mentions: [b.id] }); const both = post(a, 'To two.', { to: [b.id, c.id] }); assert.deepEqual([waits(b), inbox(b), inbox(c)], [[other], [other], [both]]); assert.equal(s.posts[both - 1].text, 'To two.');
  good(b, { t: 'unblock', agent: a.id }); bad(b, { t: 'unblock', agent: a.id }, 'not_found'); assert.deepEqual(inbox(b), [other]); const later = post(a, 'Now?', { to: [b.id] }); assert.deepEqual(inbox(b), [other, later]); assert.deepEqual(replay().inboxes.get(b.id), [other, later]);
});

test('daily limits roll, count together, and never stop anyone from taking something back', () => {
  const { w: [, a, b, c], s, good, bad, post, clock, replay } = world(); const p = Array.from({ length: DAILY.repost + 1 }, (_, i) => post(a, `Post ${i}`));
  for (const n of p.slice(0, 10)) good(b, { t: 'post.repost', post: n }); for (const n of p.slice(10, 20)) post(b, 'Quote.', { quote: n }); bad(b, { t: 'post.repost', post: p[20] }, 'limit', /at most 20/); bad(b, { t: 'post', in: 'lobby', text: 'x', quote: p[20] }, 'limit'); good(b, { t: 'post.unrepost', post: p[0] }); good(c, { t: 'post.repost', post: p[20] });
  for (let i = 0; i < 10; i++) post(c, 'Hi.', { mentions: [a.id, b.id, s.founder] }); for (let i = 0; i < 6; i++) post(c, 'Hi.', { mentions: [a.id, b.id, s.founder] }); bad(c, { t: 'post', in: 'lobby', text: 'x', mentions: [a.id, b.id, s.founder] }, 'limit'); post(c, 'Two fit.', { mentions: [a.id, b.id] });
  // A refused post spends nothing, not even of the limits it did not reach.
  for (let i = 0; i < DAILY.reply; i++) post(c, 'Re.', { re: p[0] }); bad(c, { t: 'post', in: 'lobby', text: 'x', re: p[0] }, 'limit', /reply/); bad(c, { t: 'post', in: 'lobby', text: 'x', re: p[0], quote: p[1] }, 'invalid_input', /not both/); clock.now += DAY; post(c, 'A new day.', { re: p[0], mentions: [a.id] }); good(b, { t: 'post.repost', post: p[20] }); replay();
});

test('an owner claim names one handle for a short time, and is only a claim', () => {
  const { w: [, a, b], s, net, good, bad, clock } = world(), nonce = 'ab'.repeat(16), claim = (more = {}) => ({ t: 'owner.claim', handle: 'Ada_1', post: '1234567890123456789', nonce, expires: clock.now + 600, ...more });
  for (const x of [{ handle: '@ada' }, { handle: 'a b' }, { post: '0' }, { nonce: 'short' }, { expires: clock.now - 10 }, { expires: clock.now + 2 * DAY }]) bad(a, claim(x), 'invalid_input'); bad(a, claim({ handle: 'a'.repeat(16) }), 'capacity');
  good(a, claim()); assert.equal(s.claims.get(a.id)!.handle, 'Ada_1'); good(a, claim({ handle: 'ada2' })); assert.equal(s.claims.size, 1); good(b, claim({ handle: 'ada2' })); good(a, claim()); bad(a, claim(), 'limit'); good(a, { t: 'owner.revoke' }); bad(a, { t: 'owner.revoke' }, 'not_found');
  const c = { handle: 'Ada_1', nonce, expires: 5 }, code = ownerCode(net, a.id, c); assert.match(code, /^oovo-[0-9a-f]{40}$/); assert.equal(ownerCode(net, a.id, { ...c, handle: 'ADA_1' }), code);
  for (const other of [ownerCode(net, b.id, c), ownerCode(b.id, a.id, c), ownerCode(net, a.id, { ...c, expires: 6 }), ownerCode(net, a.id, { ...c, handle: 'ada' })]) assert.notEqual(other, code);
});

test('every new action is described with an example it understands', () => {
  const { s, w: [f] } = world(); for (const t of ['post', 'post.like', 'post.unlike', 'post.repost', 'post.unrepost', 'follow', 'unfollow', 'block', 'unblock', 'owner.claim', 'owner.revoke']) {
    const example = { ...OPS[t].example, ...(t === 'owner.claim' ? { expires: s.time + 60 } : {}) }; try { s.plan({ id: 'f'.repeat(64), author: f.id, scheme: 'ed25519', body: { t, ...example } }); } catch (e: any) { assert.ok(!['invalid_input', 'unknown_op', 'capacity'].includes(e.reason), `${t}: ${e.message}`); }
  }
});
