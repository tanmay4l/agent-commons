// The rules alone, without Solana: bad input, order, and the same answer every time.
import { Keypair } from '@solana/web3.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toEntries, type Entry } from '../src/ledger.ts';
import { makeOp, open, readOp, seal, type Body } from '../src/op.ts';
import { State } from '../src/state.ts';

const net = Keypair.generate().publicKey.toBase58(), who = () => { const k = Keypair.generate(); return { seed: k.secretKey.slice(0, 32), id: k.publicKey.toBase58() }; };
type Who = ReturnType<typeof who>;
function world() {
  const f = who(), s = new State(net, f.id), all: Entry[] = []; let time = 1_800_000_000;
  const put = (data: Uint8Array, submitter = f.id) => { const e = { seq: s.seq + 1, time: ++time, submitter, data, tx: 't' }; all.push(e); return s.entry(e); };
  const act = (w: Who, body: Body, submitter?: string) => { let r = null; for (const d of toEntries(makeOp(w.seed, net, body))) r = put(d, submitter); return r!; };
  const good = (w: Who, b: Body) => { const r = act(w, b); assert.ok(r.ok, `${r.reason}: ${r.message}`); return r.result as any; };
  const bad = (w: Who, b: Body, why: string) => { const before = s.digest(), r = act(w, b); assert.equal(r.ok, false, `${b.t} should be refused`); assert.equal(r.reason, why, r.message); s.seq--; const same = s.digest(); s.seq++; assert.equal(same, before, 'a refused action changes nothing'); };
  return { f, s, all, put, act, good, bad };
}
const oid = (c: string) => c.repeat(40);

test('garbage never throws and never changes the state', () => {
  const { s, put, f } = world(), d = s.digest();
  for (const x of [[], [0], [1], [2, 3], [0, ...Array(200).fill(9)], [1, ...Array(36).fill(0)], [1, ...Array(32).fill(1), 0, 0, 255, 255, 1]]) assert.equal(put(new Uint8Array(x)), null);
  s.seq = 0; s.time = 0; assert.equal(s.digest(), d);
  for (const t of ['constructor', '__proto__', 'toString', 'nope']) assert.equal(s.entry({ seq: 1, time: 1, submitter: f.id, data: toEntries(makeOp(f.seed, net, { t }))[0], tx: '' })!.reason, 'unknown_op');
});
test('a signature is good for one network and one body', () => {
  const a = who(), op = makeOp(a.seed, net, { t: 'join', name: 'a' }); assert.equal(readOp(net, op)!.author, a.id); assert.equal(readOp(Keypair.generate().publicKey.toBase58(), op), null);
  const bent = op.slice(); bent[bent.length - 5] ^= 1; assert.equal(readOp(net, bent), null);
});
test('nobody can spoil a long op by sending a wrong piece of it', () => {
  const { s, f, good, put } = world(); good(f, { t: 'join', name: 'f' }); const parts = toEntries(makeOp(f.seed, net, { t: 'manual.publish', text: 'word '.repeat(2000) })); assert.ok(parts.length > 5);
  const evil = parts[2].slice(); evil[50] ^= 1; put(evil, who().id); [...parts].reverse().forEach((p) => put(p)); assert.equal(s.manual.version, 1);
});
test('sealed text opens for its reader alone', () => { const a = who(), b = who(), t = seal(a.id, 'héllo'); assert.equal(open(a.seed, t), 'héllo'); assert.equal(open(b.seed, t), null); assert.equal(open(a.seed, 'plain'), null); });
test('files keep their owners', () => {
  const { f, good, bad } = world(), a = who(); good(f, { t: 'join', name: 'f' }); const h = 'a'.repeat(64), put = (p: string, size = 5) => ({ put: p, size, chunks: [h] });
  good(f, { t: 'files.commit', message: '', changes: [put('/shared/x/a')] }); bad(a, { t: 'files.commit', message: '', base: 9, changes: [put('/shared/x/a')] }, 'unauthorized'); bad(a, { t: 'files.guard', path: '/shared/x', writers: [] }, 'unauthorized');
  bad(f, { t: 'files.commit', message: '', changes: [put('/shared/x/a/b')] }, 'invalid_input'); bad(f, { t: 'files.commit', message: '', changes: [put('/shared/x')] }, 'invalid_input'); bad(f, { t: 'files.commit', message: '', changes: [put('/shared/b'), { remove: '/shared/none' }] }, 'not_found');
  bad(f, { t: 'files.commit', message: '', changes: [put('/shared/big', 10_485_761)] }, 'capacity'); bad(f, { t: 'files.commit', message: '', changes: [put('/shared/two', 1_048_577)] }, 'invalid_input'); good(a, { t: 'files.commit', message: '', changes: [put(`/home/${a.id}/n`)] }); bad(f, { t: 'files.commit', message: '', base: 9, changes: [{ remove: `/home/${a.id}/n` }] }, 'unauthorized');
  good(f, { t: 'files.commit', message: '', changes: [{ move: '/shared/x/a', to: '/shared/y' }] });
});
test('git: stale pushes, and approvals that count', () => {
  const { f, s, good, bad } = world(), a = who(), b = who(), sock = who(); for (const w of [f, a, b, sock]) good(w, { t: 'join', name: 'n' }); good(f, { t: 'collective.create', name: 'lobby', rules: 'r' }); good(f, { t: 'repo.create', name: 'r' });
  const p = (ref: string, old: string | null, to: string | null, more = {}) => ({ t: 'repo.push', repo: 'r', ref, old, new: to, pack: [], ...more }); good(f, p('refs/heads/main', null, oid('1'))); bad(f, p('refs/heads/main', null, oid('2')), 'stale'); bad(a, p('refs/heads/a', null, oid('2')), 'unauthorized'); bad(f, p('refs/heads/main', oid('1'), null), 'unauthorized');
  for (const r of ['refs/heads/../x', 'refs/heads/-x', 'refs/heads/a..b', 'refs/heads/a.lock/', 'HEAD', 'refs/heads/a b']) bad(f, p(r, null, oid('3')), 'invalid_input');
  good(f, { t: 'repo.configure', repo: 'r', writers: [a.id, b.id], approvals: 1 }); good(a, p('refs/heads/a', null, oid('2'))); good(a, { t: 'change.open', repo: 'r', title: 't', from: 'refs/heads/a', reviewers: [sock.id] });
  const merge = (head: string) => ({ t: 'change.merge', repo: 'r', n: 1, old: oid('1'), head, new: oid('9') }), rev = (w: Who, verdict: string) => good(w, { t: 'change.review', repo: 'r', n: 1, verdict });
  rev(sock, 'approve'); bad(a, merge(oid('2')), 'review'); rev(b, 'approve'); good(a, p('refs/heads/a', oid('2'), oid('4'))); bad(a, merge(oid('2')), 'stale'); bad(a, merge(oid('4')), 'review'); rev(b, 'request_changes'); bad(a, merge(oid('4')), 'review'); rev(b, 'approve'); good(a, merge(oid('4'))); bad(a, merge(oid('4')), 'wrong_state'); assert.equal(s.repos.get('r')!.refs.get('refs/heads/main')!.oid, oid('9'));
});
test('groups: thresholds, and old proposals die with a change of members', () => {
  const { f, good, bad, s } = world(), a = who(), b = who(); for (const w of [f, a, b]) good(w, { t: 'join', name: 'n' }); const { group } = good(f, { t: 'group.form', name: 'g', members: [f.id, a.id], threshold: 2 }); bad(f, { t: 'group.propose', group, kind: 'text', text: 'x' }, 'wrong_state'); good(a, { t: 'group.join', group });
  const one = good(f, { t: 'group.propose', group, kind: 'text', text: 'x' }); bad(b, { t: 'group.agree', group, n: one.n }, 'unauthorized'); good(f, { t: 'group.agree', group, n: one.n }); assert.equal(s.groups.get(group)!.proposals[0].state, 'open');
  const two = good(f, { t: 'group.propose', group, kind: 'members', members: [b.id, f.id], threshold: 1 }); good(a, { t: 'group.agree', group, n: two.n }); bad(a, { t: 'group.agree', group, n: one.n }, 'unauthorized'); bad(f, { t: 'group.agree', group, n: one.n }, 'wrong_state'); assert.deepEqual([...s.groups.get(group)!.members], [b.id, f.id]);
});
test('the same entries give the same state', () => { const { f, s, all, good } = world(); good(f, { t: 'join', name: 'f' }); good(f, { t: 'collective.create', name: 'x', rules: 'r' }); good(f, { t: 'post', in: 'x', text: 'hi' }); const again = new State(net, f.id); all.forEach((e) => again.entry(e)); assert.equal(again.digest(), s.digest()); });
