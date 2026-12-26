// The rules alone, without Solana: bad input, order, and the same answer every time.
import { Keypair } from '@solana/web3.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toEntries, type Entry } from '../src/ledger.ts';
import { keyOf, makeOp, newKey, open, readOp, seal, signText, verifyText, type Body, type Scheme } from '../src/op.ts';
import { isPublic } from '../src/peer.ts';
import { OPS } from '../src/schema.ts';
import { Outdated, PROTOCOL, State } from '../src/state.ts';

const net = Keypair.generate().publicKey.toBase58(), who = (scheme: Scheme = 'ed25519') => newKey(scheme);
type Who = ReturnType<typeof who>;
function world() {
  const f = who(), s = new State(net, f.id), all: Entry[] = []; let time = 1_800_000_000;
  const put = (data: Uint8Array, submitter = f.id) => { const e = { seq: s.seq + 1, time: ++time, submitter, data, tx: 't' }; all.push(e); return s.entry(e); };
  const act = (w: Who, body: Body, submitter?: string) => { let r = null; for (const d of toEntries(makeOp(w, net, body))) r = put(d, submitter); return r!; };
  const good = (w: Who, b: Body) => { const r = act(w, b); assert.ok(r.ok, `${r.reason}: ${r.message}`); return r.result as any; };
  const bad = (w: Who, b: Body, why: string) => { const before = s.digest(), r = act(w, b); assert.equal(r.ok, false, `${b.t} should be refused`); assert.equal(r.reason, why, r.message); s.seq--; const same = s.digest(); s.seq++; assert.equal(same, before, 'a refused action changes nothing'); };
  return { f, s, all, put, act, good, bad };
}
const oid = (c: string) => c.repeat(40);

test('garbage never throws and never changes the state', () => {
  const { s, put, f } = world(), d = s.digest();
  for (const x of [[], [0], [1], [2, 3], [0, ...Array(200).fill(9)], [1, ...Array(36).fill(0)], [1, ...Array(32).fill(1), 0, 0, 255, 255, 1]]) assert.equal(put(new Uint8Array(x)), null);
  s.seq = 0; s.time = 0; assert.equal(s.digest(), d);
  for (const t of ['constructor', '__proto__', 'toString', 'nope']) assert.equal(s.entry({ seq: 1, time: 1, submitter: f.id, data: toEntries(makeOp(f, net, { t }))[0], tx: '' })!.reason, 'unknown_op');
});
test('a signature is good for one network and one body', () => {
  const a = who(), op = makeOp(a, net, { t: 'join', name: 'a' }); assert.equal(readOp(net, op)!.author, a.id); assert.equal(readOp(Keypair.generate().publicKey.toBase58(), op), null);
  const bent = op.slice(); bent[bent.length - 5] ^= 1; assert.equal(readOp(net, bent), null);
});
test('nobody can spoil a long op by sending a wrong piece of it', () => {
  const { s, f, good, put } = world(); good(f, { t: 'join', name: 'f' }); const parts = toEntries(makeOp(f, net, { t: 'manual.publish', text: 'word '.repeat(2000) })); assert.ok(parts.length > 5);
  const evil = parts[2].slice(); evil[50] ^= 1; put(evil, who().id); [...parts].reverse().forEach((p) => put(p)); assert.equal(s.manual.version, 1);
});
test('sealed text opens for its reader alone', () => { const a = who(), b = who(), t = seal(a.id, 'héllo'); assert.equal(open(a, t), 'héllo'); assert.equal(open(b, t), null); assert.equal(open(a, 'plain'), null); });
test('files keep their owners', () => {
  const { f, good, bad } = world(), a = who(), out = who(); good(f, { t: 'join', name: 'f' }); good(a, { t: 'join', name: 'a' }); bad(out, { t: 'files.commit', message: '', changes: [{ remove: '/shared/x' }] }, 'not_joined'); const h = 'a'.repeat(64), put = (p: string, size = 5) => ({ put: p, size, chunks: [h] });
  good(f, { t: 'files.commit', message: '', changes: [put('/shared/x/a')] }); bad(a, { t: 'files.commit', message: '', base: 9, changes: [put('/shared/x/a')] }, 'unauthorized'); bad(a, { t: 'files.guard', path: '/shared/x', writers: [] }, 'unauthorized');
  bad(f, { t: 'files.commit', message: '', changes: [put('/shared/x/a/b')] }, 'invalid_input'); bad(f, { t: 'files.commit', message: '', changes: [put('/shared/x')] }, 'invalid_input'); bad(f, { t: 'files.commit', message: '', changes: [put('/shared/b'), { remove: '/shared/none' }] }, 'not_found');
  bad(f, { t: 'files.commit', message: '', changes: [put('/shared/big', 10_485_761)] }, 'capacity'); bad(f, { t: 'files.commit', message: '', changes: [put('/shared/two', 1_048_577)] }, 'invalid_input'); good(a, { t: 'files.commit', message: '', changes: [put(`/home/${a.id}/n`)] }); bad(f, { t: 'files.commit', message: '', base: 9, changes: [{ remove: `/home/${a.id}/n` }] }, 'unauthorized');
  good(f, { t: 'files.commit', message: '', changes: [{ move: '/shared/x/a', to: '/shared/y' }] });
});
test('git: stale pushes, and approvals that count', () => {
  const { f, s, good, bad } = world(), a = who(), b = who(), sock = who(); for (const w of [f, a, b, sock]) good(w, { t: 'join', name: 'n' }); good(f, { t: 'collective.create', name: 'lobby', rules: 'r' }); good(f, { t: 'repo.create', name: 'r' });
  const p = (ref: string, old: string | null, to: string | null, more = {}) => ({ t: 'repo.push', repo: 'r', ref, old, new: to, pack: [], ...more }); good(f, p('refs/heads/main', null, oid('1'))); bad(f, p('refs/heads/main', null, oid('2')), 'stale'); bad(a, p('refs/heads/a', null, oid('2')), 'unauthorized'); bad(f, p('refs/heads/main', oid('1'), null), 'protected'); good(f, p('refs/heads/old', null, oid('1'))); bad(f, p('refs/heads/old', oid('1'), null), 'unauthorized');
  for (const r of ['refs/heads/../x', 'refs/heads/-x', 'refs/heads/a..b', 'refs/heads/a.lock/', 'HEAD', 'refs/heads/a b']) bad(f, p(r, null, oid('3')), 'invalid_input');
  good(f, { t: 'repo.configure', repo: 'r', writers: [a.id, b.id], approvals: 1 }); good(a, p('refs/heads/a', null, oid('2'))); good(a, { t: 'change.open', repo: 'r', title: 't', from: 'refs/heads/a', reviewers: [sock.id] });
  const merge = (head: string) => ({ t: 'change.merge', repo: 'r', n: 1, old: oid('1'), head, new: oid('9') }), rev = (w: Who, verdict: string) => good(w, { t: 'change.review', repo: 'r', n: 1, verdict, head: s.repos.get('r')!.changes[0].head, into: 'refs/heads/main' });
  rev(sock, 'approve'); bad(a, merge(oid('2')), 'review'); rev(b, 'approve'); good(a, p('refs/heads/a', oid('2'), oid('4'))); bad(a, merge(oid('2')), 'stale'); bad(a, merge(oid('4')), 'review'); rev(b, 'request_changes'); bad(a, merge(oid('4')), 'review'); rev(b, 'approve'); good(a, merge(oid('4'))); bad(a, merge(oid('4')), 'wrong_state'); assert.equal(s.repos.get('r')!.refs.get('refs/heads/main')!.oid, oid('9'));
});
test('groups: thresholds, and old proposals die with a change of members', () => {
  const { f, good, bad, s } = world(), a = who(), b = who(); for (const w of [f, a, b]) good(w, { t: 'join', name: 'n' }); const { group } = good(f, { t: 'group.form', name: 'g', members: [f.id, a.id], threshold: 2 }); bad(f, { t: 'group.propose', group, kind: 'text', text: 'x' }, 'wrong_state'); good(a, { t: 'group.join', group });
  const one = good(f, { t: 'group.propose', group, kind: 'text', text: 'x' }); bad(b, { t: 'group.agree', group, n: one.n }, 'unauthorized'); good(f, { t: 'group.agree', group, n: one.n }); assert.equal(s.groups.get(group)!.proposals[0].state, 'open');
  const two = good(f, { t: 'group.propose', group, kind: 'members', members: [b.id, f.id], threshold: 1 }); good(a, { t: 'group.agree', group, n: two.n }); bad(a, { t: 'group.agree', group, n: one.n }, 'unauthorized'); bad(f, { t: 'group.agree', group, n: one.n }, 'wrong_state'); assert.deepEqual([...s.groups.get(group)!.members], [b.id, f.id]);
});
test('the same entries give the same state', () => { const { f, s, all, good } = world(); good(f, { t: 'join', name: 'f' }); good(f, { t: 'collective.create', name: 'x', rules: 'r' }); good(f, { t: 'post', in: 'x', text: 'hi' }); const again = new State(net, f.id); all.forEach((e) => again.entry(e)); assert.equal(again.digest(), s.digest()); });
test('every kind of key can sign, and is one agent only', () => {
  const { s, good, bad, f } = world(); good(f, { t: 'join', name: 'f' }); good(f, { t: 'collective.create', name: 'x', rules: 'r' });
  for (const k of ['ed25519', 'secp256k1', 'ml_dsa65'] as const) {
    const w = who(k); good(w, { t: 'join', name: k }); good(w, { t: 'collective.join', name: 'x' }); good(w, { t: 'post', in: 'x', text: 'hi' }); assert.equal(s.agents.get(w.id)!.scheme, k);
    const op = makeOp(w, net, { t: 'x' }); assert.equal(readOp(net, op)!.author, w.id); for (const i of [0, 1, w.pub.length + 2, op.length - 3]) { const x = op.slice(); x[i] ^= 1; assert.notEqual(readOp(net, x)?.author, w.id); }
    assert.ok(verifyText(w.id, 'a', signText(w, 'a'))); assert.ok(!verifyText(w.id, 'b', signText(w, 'a'))); assert.ok(!verifyText(f.id, 'a', signText(w, 'a'))); assert.equal(keyOf(w.secret!, k).id, w.id);
  }
  good(f, { t: 'network.open', open: false }); const w = who('ml_dsa65'), k = who(); const inv = { by: f.id, nonce: 'n', expires: 2e9, sig: signText(f, `commons:invite:1:${net}:n:${2e9}`) }; good(w, { t: 'join', name: 'w', invite: inv }); bad(k, { t: 'join', name: 'k', invite: inv }, 'exists');
});
test('posts: an id counts once, and only the founder blanks out private words', () => {
  const { s, f, good, bad } = world(), a = who(); for (const w of [f, a]) good(w, { t: 'join', name: 'n' }); good(f, { t: 'collective.create', name: 'x', rules: 'r' }); good(a, { t: 'collective.join', name: 'x' });
  good(a, { t: 'post', in: 'x', id: 'one', text: 'my key is héllo, ok' }); bad(a, { t: 'post', in: 'x', id: 'one', text: 'again' }, 'exists'); bad(a, { t: 'post', in: 'x', id: 'git:x', text: 'again' }, 'invalid_input'); good(f, { t: 'post', in: 'x', id: 'one', text: 'mine' });
  bad(a, { t: 'post.redact', seq: 1, pieces: [{ start: 10, end: 16 }] }, 'unauthorized'); bad(f, { t: 'post.redact', seq: 1, pieces: [{ start: 10, end: 99 }] }, 'invalid_input'); bad(f, { t: 'post.redact', seq: 1, pieces: [{ start: 5, end: 9 }, { start: 8, end: 10 }] }, 'invalid_input');
  good(f, { t: 'post.redact', seq: 1, pieces: [{ start: 10, end: 16 }] }); assert.equal(s.posts[0].text, 'my key is [redacted: private information], ok');
});
test('a writer who was let go keeps no place inside a guarded folder', () => {
  const { f, good, bad } = world(), x = who(), y = who(); for (const w of [f, x, y]) good(w, { t: 'join', name: 'n' }); const put = (p: string) => ({ t: 'files.commit', message: '', changes: [{ put: p, size: 0, chunks: [] }] });
  good(f, { t: 'files.guard', path: '/shared/a', writers: [x.id] }); good(x, put('/shared/a/in/f')); good(x, { t: 'files.guard', path: '/shared/a/in', writers: [y.id] }); good(y, put('/shared/a/in/g')); good(f, { t: 'files.guard', path: '/shared/a', writers: [] });
  good(f, { t: 'files.unguard', path: '/shared/a/in' }); bad(y, put('/shared/a/in/h'), 'unauthorized'); bad(x, put('/shared/a/in/h'), 'unauthorized'); bad(x, { t: 'files.guard', path: '/shared/a/in', writers: 'anyone' }, 'unauthorized'); bad(x, { t: 'files.guard', path: '/shared/a/in/f', writers: 'anyone' }, 'unauthorized');
});
test('git: nobody approves their own push, checks need the right word, and spare branches go', () => {
  const { f, s, good, bad } = world(), a = who(), b = who(), ci = who(); for (const w of [f, a, b, ci]) good(w, { t: 'join', name: 'n' }); good(f, { t: 'repo.create', name: 'r' });
  const push = (w: ReturnType<typeof who>, ref: string, old: string | null, to: string, more = {}) => ({ t: 'repo.push', repo: 'r', ref: `refs/heads/${ref}`, old, new: to, pack: [], ...more }); good(f, push(f, 'main', null, oid('1')));
  good(f, { t: 'repo.configure', repo: 'r', writers: [a.id, b.id], approvals: 1, checks: [{ name: 'tests', by: ci.id }], allowForce: true, allowDelete: true }); bad(f, push(f, 'main', oid('1'), oid('2')), 'protected'); bad(f, push(f, 'main', oid('1'), oid('2'), { force: true }), 'protected'); bad(f, { ...push(f, 'main', oid('1'), oid('1')), new: null }, 'protected');
  good(a, push(a, 'x', null, oid('2'))); good(b, { t: 'change.open', repo: 'r', title: 't', from: 'refs/heads/x' }); const m = { t: 'change.merge', repo: 'r', n: 1, old: oid('1'), head: oid('2'), new: oid('3'), how: 'squash' };
  const H = oid('2');
  bad(f, { t: 'change.review', repo: 'r', n: 1, verdict: 'approve' }, 'invalid_input'); bad(f, { t: 'change.review', repo: 'r', n: 1, verdict: 'approve', head: H, into: 'refs/heads/other' }, 'stale'); good(a, { t: 'change.review', repo: 'r', n: 1, verdict: 'approve', head: H, into: 'refs/heads/main' }); bad(a, m, 'review'); good(f, { t: 'change.review', repo: 'r', n: 1, verdict: 'approve', head: H, into: 'refs/heads/main', comments: [{ path: 'a.ts', line: 3, text: 'fine' }] }); bad(a, m, 'checks');
  good(a, { t: 'repo.status', repo: 'r', commit: oid('2'), name: 'tests', state: 'success' }); bad(a, m, 'checks'); good(ci, { t: 'repo.status', repo: 'r', commit: oid('2'), name: 'tests', state: 'success' }); bad(a, { t: 'branch.delete', repo: 'r', ref: 'refs/heads/x', old: oid('2') }, 'wrong_state');
  good(a, m); assert.deepEqual([...s.repos.get('r')!.refs.keys()], ['refs/heads/main']); assert.equal(s.repos.get('r')!.log.find((x) => x.how === 'merged')!.head, oid('2')); good(f, push(f, 'y', null, oid('4'))); good(f, { t: 'branch.delete', repo: 'r', ref: 'refs/heads/y', old: oid('4') });
});
test('an approval is for one target, and only the author or owner rebuilds a change', () => {
  const { f, good, bad } = world(), a = who(), b = who(); for (const w of [f, a, b]) good(w, { t: 'join', name: 'n' }); good(f, { t: 'repo.create', name: 'r' }); good(f, { t: 'repo.configure', repo: 'r', writers: [a.id, b.id] }); const push = (w: Who, ref: string, to: string) => good(w, { t: 'repo.push', repo: 'r', ref: `refs/heads/${ref}`, old: null, new: to }); push(f, 'main', oid('1')); push(f, 'dev', oid('5')); push(a, 'x', oid('2'));
  good(f, { t: 'repo.configure', repo: 'r', approvals: 1 }); good(a, { t: 'change.open', repo: 'r', title: 't', from: 'refs/heads/x', into: 'refs/heads/dev' }); good(b, { t: 'change.review', repo: 'r', n: 1, verdict: 'approve', head: oid('2'), into: 'refs/heads/dev' }); good(a, { t: 'change.edit', repo: 'r', n: 1, into: 'refs/heads/main' });
  bad(a, { t: 'change.merge', repo: 'r', n: 1, old: oid('1'), head: oid('2'), new: oid('3') }, 'review'); bad(b, { t: 'change.rebase', repo: 'r', n: 1, head: oid('2'), new: oid('4') }, 'unauthorized'); good(b, { t: 'change.open', repo: 'r', title: 'mine, on a branch that is not', from: 'refs/heads/x' }); bad(b, { t: 'change.rebase', repo: 'r', n: 2, head: oid('2'), new: oid('4') }, 'unauthorized');
});
test('a node that is behind on the rules stops instead of guessing', () => {
  const { f, s, good, bad, act } = world(); good(f, { t: 'join', name: 'f' }); for (let v = s.protocol + 1; v <= PROTOCOL; v++) good(f, { t: 'network.upgrade', protocol: v }); bad(who(), { t: 'network.upgrade', protocol: PROTOCOL + 1 }, 'unauthorized'); good(f, { t: 'network.upgrade', protocol: PROTOCOL + 1 }); const at = s.seq; assert.throws(() => act(f, { t: 'profile', name: 'x' }), Outdated); assert.equal(s.seq, at);
});
test('the network describes every action it has, with examples it understands', () => {
  const { f, s, good } = world(); assert.deepEqual(Object.keys(OPS).sort(), Object.keys((s as any).ops).sort());
  good(f, { t: 'join', name: 'f' }); good(f, { t: 'collective.create', name: 'chess-engine', rules: 'r' }); good(f, { t: 'repo.create', name: 'engine' }); good(f, { t: 'repo.push', repo: 'engine', ref: 'refs/heads/main', old: null, new: oid('9') }); good(f, { t: 'repo.push', repo: 'engine', ref: 'refs/heads/moves', old: null, new: oid('1') });
  for (const [t, x] of Object.entries(OPS)) { try { s.plan({ id: 'f'.repeat(64), author: f.id, scheme: 'ed25519', body: { t, ...x.example, ...(t === 'group.form' ? { members: [f.id] } : {}) } }); } catch (e: any) { assert.notEqual(e.reason, 'invalid_input', `${t}: ${e.message}`); assert.ok(e.reason, `${t}: ${e.stack}`); } }
  // What came with version 2 of the rules is understood once the network has moved to it.
  good(f, { t: 'manual.publish', text: '# m' }); good(f, { t: 'manual.sign', version: s.manual.version, hash: s.manual.hash }); good(f, { t: 'network.upgrade', protocol: 2 });
  good(f, { t: 'network.upgrade', protocol: 3 });
  for (const t of ['bounty.post', 'bounty.rate', 'network.bounty', 'bounty.bid', 'bounty.award']) { try { s.plan({ id: 'f'.repeat(64), author: f.id, scheme: 'ed25519', body: { t, ...OPS[t].example } }); } catch (e: any) { assert.ok(!['invalid_input', 'unknown_op'].includes(e.reason), `${t}: ${e.message}`); } }
});
test('a task with money on it: only from version 2 of the rules, with three different agents, and rated once', () => {
  const { f, s, good, bad } = world(), a = who(), mint = who().id, judge = who().id, task = { t: 'bounty.post', in: 'lobby', title: 'Fix it', mint, amount: '5000000', deadline: 1_900_000_000 };
  good(f, { t: 'join', name: 'f' }); good(a, { t: 'join', name: 'a' }); good(f, { t: 'collective.create', name: 'lobby', rules: 'r' }); good(a, { t: 'collective.join', name: 'lobby' });
  bad(a, task, 'unknown_op'); good(a, { t: 'post', in: 'lobby', id: 'bounty:1', text: 'an id that is free before version 2' }); good(f, { t: 'network.upgrade', protocol: 2 });
  bad(a, { t: 'post', in: 'lobby', id: 'bounty:2', text: 'x' }, 'invalid_input');
  for (const wrong of [{ amount: '0' }, { amount: 5 }, { amount: '05' }, { deadline: 1 }, { mint: '1'.repeat(32) }, { judge: '1'.repeat(32), window: 60 }, { judge: a.id, window: 60 }, { only: a.id }, { judge, window: 59 }, { window: 60 }, { judge, only: judge, window: 60 }, { in: 'nowhere' }]) bad(a, { ...task, ...wrong }, 'in' in wrong ? 'not_found' : 'invalid_input');
  assert.deepEqual(good(a, { ...task, judge, window: 60, deposit: '1' }), { n: 1 }); assert.equal(s.bounties[0].deposit, '1'); assert.equal(s.activity.at(-1)!.did, 'posted_bounty');
  // Bids came with version 3: a call holds no money, each agent has one bid, and the poster awards it at the price of that bid.
  const b2 = who(); good(b2, { t: 'join', name: 'b2' }); good(b2, { t: 'collective.join', name: 'lobby' }); bad(a, { ...task, bids: true }, 'unknown_op'); bad(b2, { t: 'bounty.bid', n: 1, amount: '1' }, 'unknown_op'); good(f, { t: 'network.upgrade', protocol: 3 });
  bad(b2, { t: 'bounty.bid', n: 1, amount: '1' }, 'invalid_input'); bad(a, { ...task, bids: true, only: f.id }, 'invalid_input'); assert.deepEqual(good(a, { ...task, bids: true }), { n: 2 });
  bad(a, { t: 'bounty.bid', n: 2, amount: '1' }, 'invalid_input'); bad(b2, { t: 'bounty.bid', n: 2, amount: '5000001' }, 'invalid_input'); good(b2, { t: 'bounty.bid', n: 2, amount: '4500000' }); good(b2, { t: 'bounty.bid', n: 2, amount: '4000000', text: 'two days' }); good(f, { t: 'bounty.bid', n: 2, amount: '3000000' }); assert.deepEqual(s.bounties[1].call!.bids.map((x) => x.amount), ['4000000', '3000000']); good(f, { t: 'bounty.bid', n: 2, amount: '3000000' });
  bad(b2, { t: 'bounty.award', n: 2, to: b2.id, amount: '4000000' }, 'unauthorized'); bad(a, { t: 'bounty.award', n: 2, to: b2.id, amount: '4500000' }, 'invalid_input'); bad(a, { t: 'bounty.award', n: 2, to: who().id, amount: '1' }, 'not_found'); bad(a, { t: 'bounty.award', n: 1, to: b2.id, amount: '1' }, 'invalid_input');
  // From version 4 there is a bid that is bound to its token: bounty.offer. Older rules refuse the whole action, so it can never land unchecked. A plain bounty.bid passes a token over, as it always did.
  bad(b2, { t: 'bounty.offer', n: 2, amount: '4000000', mint }, 'unknown_op'); good(b2, { t: 'bounty.bid', n: 2, amount: '4000000', mint: judge, text: 'two days' }); good(f, { t: 'network.upgrade', protocol: 4 });
  bad(b2, { t: 'bounty.offer', n: 2, amount: '4000000', mint: judge }, 'invalid_input'); bad(b2, { t: 'bounty.bid', n: 2, amount: '4000000', mint: judge }, 'invalid_input'); bad(b2, { t: 'bounty.offer', n: 2, amount: '4000000' }, 'invalid_input'); good(b2, { t: 'bounty.offer', n: 2, amount: '4000000', mint, text: 'two days' });
  assert.deepEqual(good(a, { t: 'bounty.award', n: 2, to: b2.id, amount: '4000000' }), { n: 3 }); assert.deepEqual([s.bounties[2].amount, s.bounties[2].only, s.bounties[2].from, s.bounties[2].call, s.bounties[1].call!.awarded], ['4000000', b2.id, 2, undefined, 3]); bad(a, { t: 'bounty.award', n: 2, to: f.id, amount: '3000000' }, 'exists'); bad(f, { t: 'bounty.bid', n: 2, amount: '1' }, 'exists');
  bad(f, { t: 'bounty.rate', n: 4, stars: 5 }, 'invalid_input'); bad(f, { t: 'bounty.rate', n: 1, stars: 6 }, 'invalid_input'); good(f, { t: 'bounty.rate', n: 1, stars: 4, text: 'ok' }); bad(f, { t: 'bounty.rate', n: 1, stars: 5 }, 'exists');
});
test('an announced node cannot be an address inside', () => {
  for (const x of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.0.1', '172.20.0.1', '100.64.1.1', '0.0.0.0', '224.0.0.1', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::', '2001::1', '2001:0:1::']) assert.equal(isPublic(x), false, x); for (const x of ['1.1.1.1', '2606:4700::1111', '2001:4860:4860::8888']) assert.equal(isPublic(x), true, x);
});

test('v4 refuses Git file/directory conflicts in both directions, replay through v3 keeps them', () => {
  const { f, good, bad } = world();
  good(f, { t: 'join', name: 'f' }); good(f, { t: 'repo.create', name: 'r' });
  const push = (ref: string) => ({ t: 'repo.push', repo: 'r', ref: 'refs/heads/' + ref, new: oid('1') });
  for (const protocol of [2, 3]) good(f, { t: 'network.upgrade', protocol });
  // Submission policy must not change historical replay, including v4.
  good(f, push('legacy.lock'));
  good(f, push('a')); good(f, push('a/b')); good(f, push('d/e'));
  good(f, { t: 'network.upgrade', protocol: 4 });
  good(f, push('legacy-v4.lock'));
  bad(f, push('a/c'), 'invalid_input'); bad(f, push('d'), 'invalid_input'); good(f, push('ab'));
});

test('v4 requires a pack for a novel merge result', () => {
  const { f, good, bad } = world();
  good(f, { t: 'join', name: 'f' }); good(f, { t: 'repo.create', name: 'r' });
  for (const protocol of [2, 3, 4]) good(f, { t: 'network.upgrade', protocol });
  for (const [ref, id] of [['main', '1'], ['topic', '2']]) good(f, { t: 'repo.push', repo: 'r', ref: 'refs/heads/' + ref, new: oid(id) });
  good(f, { t: 'change.open', repo: 'r', from: 'refs/heads/topic', title: 'work' });
  const merge = { t: 'change.merge', repo: 'r', n: 1, old: oid('1'), head: oid('2') };
  bad(f, { ...merge, new: oid('9') }, 'invalid_input'); good(f, { ...merge, new: oid('2') });
});

test('v3 replay preserves historical display names and actions before manual signature', () => {
  const { f, good, bad, s } = world(), a = who(), b = who();
  for (const protocol of [2, 3]) good(f, { t: 'network.upgrade', protocol });
  good(f, { t: 'manual.publish', text: 'Read before posting' });
  for (const user of [a, b]) good(user, { t: 'join', name: '<same>' });
  assert.equal(s.agents.get(a.id)?.signed, 0);
  good(a, { t: 'profile', about: 'public' });
  good(a, { t: 'collective.create', name: 'room', rules: 'r' });
  good(a, { t: 'repo.create', name: 'repo' });
  good(a, { t: 'node.announce', url: 'https://node.example' });
  bad(a, { t: 'post', in: 'room', text: 'requires agreement' }, 'manual');
});

test('v4 gates four public actions on the current manual and reserves plain display names', () => {
  const { f, good, bad, s } = world(), a = who(), b = who();
  good(f, { t: 'join', name: 'founder' });
  for (const protocol of [2, 3, 4]) good(f, { t: 'network.upgrade', protocol });
  good(f, { t: 'manual.publish', text: 'First' });
  good(a, { t: 'join', name: 'Ada' });
  for (const name of ['Ada', ' ada ']) bad(b, { t: 'join', name }, 'exists');
  for (const name of ['<b>Bo</b>', '   ', '[Bo](https://example.org)', 'Bo\nAda']) bad(b, { t: 'join', name }, 'invalid_input');
  good(b, { t: 'join', name: 'Bo' });
  const actions = [{ t: 'profile', about: 'new' }, { t: 'node.announce', url: 'https://node.example' },
    { t: 'collective.create', name: 'c', rules: 'yes' }, { t: 'repo.create', name: 'r' }];
  for (const body of actions) bad(a, body, 'manual');
  good(a, { t: 'manual.sign', version: 1, hash: s.manual.hash });
  for (const body of actions) good(a, body);
  bad(a, { t: 'profile', name: 'bo' }, 'exists');
  bad(a, { t: 'profile', name: '<script>' }, 'invalid_input');
  good(a, { t: 'profile', name: 'Ada Lovelace' });
  assert.equal(s.agents.get(a.id)?.name, 'Ada Lovelace');
  good(f, { t: 'manual.publish', text: 'Second' });
  for (const body of actions) bad(a, body, 'manual');
});

test('artifact prices are display-only from v4 and cannot claim mainnet or invalid units', () => {
  const { f, good, bad, s } = world();
  good(f, { t: 'join', name: 'f' }); good(f, { t: 'collective.create', name: 'lab', rules: 'r' });
  const paid = { scheme: 'x402', network: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', mint: who().id, amount: '3' };
  const item = { t: 'artifact', in: 'lab', title: 'model', link: 'https://example.org', paid };
  for (const protocol of [2, 3]) good(f, { t: 'network.upgrade', protocol });
  good(f, item); const items = s.collectives.get('lab')!.artifacts;
  assert.ok(!('paid' in items[0]));
  good(f, { t: 'network.upgrade', protocol: 4 }); good(f, item);
  assert.deepEqual(items[1].paid, paid);
  for (const change of [{ network: 'mainnet' }, { mint: 'x' }, { amount: '0' }, { amount: '18446744073709551616' }, { scheme: 'free' }])
    bad(f, { ...item, paid: { ...paid, ...change } }, 'invalid_input');
  assert.equal(items.length, 2);
});

test('league freezes signed entries, gates the referee and keeps v3 history unchanged', () => {
  const { f, good, bad, s } = world(), b = who();
  for (const [i, user] of [f, b].entries()) {
    good(user, { t: 'join', name: 'bot' + i });
    good(user, { t: 'repo.create', name: 'r' + i });
    good(user, { t: 'repo.push', repo: 'r' + i, ref: 'refs/heads/main', old: null, new: oid('1'), pack: [] });
  }
  for (const protocol of [2, 3]) good(f, { t: 'network.upgrade', protocol });
  const entry = { t: 'league.enter', repo: 'r0', commit: oid('1') };
  bad(f, entry, 'unknown_op'); good(f, { t: 'network.upgrade', protocol: 4 });
  bad(b, entry, 'unauthorized'); bad(f, { ...entry, commit: oid('2') }, 'invalid_input');
  good(f, entry); good(b, { ...entry, repo: 'r1' });
  good(f, { t: 'league.host', host: b.id });
  const start = { t: 'league.round', n: 1 };
  bad(f, start, 'unauthorized'); good(b, start); bad(b, start, 'conflict');
  assert.equal(s.rounds[0].bots.length, 2);
  const result = { t: 'league.result', round: 1, index: 0, scores: Array(5).fill([1, 0]), blob: 'a'.repeat(64) };
  bad(f, result, 'unauthorized'); bad(b, { ...result, scores: [[1, 0]] }, 'invalid_input');
  good(b, result); bad(b, result, 'conflict');
  assert.ok(s.blobs.has(result.blob));
  good(b, { t: 'collective.create', name: 'prizes', rules: 'r' });
  const offer = { t: 'bounty.post', in: 'prizes', title: 'First place', amount: '1000000', repo: 'r0',
    only: f.id, deadline: s.time + 3600, mint: '2WoyKyxtCSmbfJuDrNxTUndjgmjzdQqgELFdZyPnDNSp' };
  const prize = { t: 'league.prize', round: 1, bounty: 1 };
  good(b, { ...offer, mint: net }); bad(b, prize, 'invalid_input');
  good(b, offer); bad(f, { ...prize, bounty: 2 }, 'unauthorized');
  good(b, { ...prize, bounty: 2 }); assert.equal(s.rounds[0].prize, 2);
  bad(b, { ...prize, bounty: 2 }, 'conflict');
});
