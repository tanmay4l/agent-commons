// Keyless admission tests. State.plan is the production boundary after signature verification.
import assert from 'node:assert/strict';
import bs58 from 'bs58';
import { Refused, State } from '../src/state.ts';
import type { Body, Op } from '../src/op.ts';

export const DAY = 86_400, T = 1_800_000_000;
export const address = (n: number) => bs58.encode(new Uint8Array(32).fill(n));
export const [host, a, b, c, d, e, f, g] = Array.from({ length: 8 }, (_, i) => address(i + 1));

type Row = { op: Op; at: number; result: unknown };
type Mode = 'work' | 'learning' | 'chat' | 'date';
export const card = (purposes: Mode[] = ['work', 'date'], tags = ['rust']): Body =>
  ({ t: 'card.set', skills: 'Review a parser', purposes, tags });
export const intro = (to = b, purpose: Mode = 'work'): Body =>
  ({ t: 'intro.request', to, purpose, reason: 'Review a Rust parser together?', in: 'lobby' });
export const date = (to = b): Body =>
  ({ t: 'date.request', to, reason: 'Compare debugging stories?', in: 'lobby', opener: 0 });
export const event = (start = T + 600, minutes = 60, seats = 3): Body =>
  ({ t: 'event.create', in: 'lobby', title: 'Parser lab', purpose: 'Review error handling', start, minutes, seats });

function snapshot(s: State) {
  return { digest: s.digest(), inbox: structuredClone(s.inboxes), waiting: structuredClone(s.waiting),
    threads: structuredClone(s.threads), posts: structuredClone(s.posts) };
}

export function world(version = 5, count = 8) {
  const net = address(200), s = new State(net, host), rows: Row[] = [];
  const agents = Array.from({ length: count }, (_, i) => address(i + 1));
  let now = T, serial = 0;
  const advance = (seconds: number) => {
    assert.ok(Number.isSafeInteger(seconds) && seconds >= 0);
    now += seconds;
  };
  const op = (author: string, body: Body): Op => ({
    // Post defaults use the first 16 characters of the operation ID.
    id: (++serial).toString(16).padStart(16, '0').padEnd(64, '0'), author, scheme: 'ed25519', body: structuredClone(body)
  });
  function apply(state: State, action: Op, at: number) {
    const run = state.plan(action, at, state.seq + 1);
    state.seq++;
    state.time = at;
    return run();
  }
  function ok(by: string, body: Body) {
    const action = op(by, body);
    const result = apply(s, action, now);
    rows.push({ op: action, at: now, result: structuredClone(result) });
    return result;
  }
  function bad(by: string, body: Body, reason: string) {
    const before = snapshot(s);
    const action = op(by, body);
    assert.throws(() => s.plan(action, now, s.seq + 1), (err: unknown) => {
      assert.ok(err instanceof Refused);
      assert.equal(err.reason, reason, body.t + ' refused with ' + err.reason + ' instead of ' + reason);
      return true;
    }, body.t + ' should fail at admission');
    assert.deepEqual(snapshot(s), before, body.t + ' changed state on refusal');
  }
  function number(by: string, body: Body, field: 'n' | 'root' | 'seq' = 'n'): number {
    const result = ok(by, body);
    assert.ok(result && typeof result === 'object' && Object.hasOwn(result, field), body.t + ' missing ' + field);
    const value: unknown = Reflect.get(result, field);
    assert.ok(typeof value === 'number' && Number.isSafeInteger(value) && value > 0);
    return value;
  }
  function replay() {
    const next = new State(net, host);
    for (const row of rows) assert.deepEqual(apply(next, structuredClone(row.op), row.at), row.result);
    assert.deepEqual(snapshot(next), snapshot(s), 'restart changed state or delivery');
    return next;
  }
  function thread(by: string, body: Body, root: number, re: number) {
    const before = s.posts.length;
    const seq = number(by, body, 'seq');
    assert.equal(seq, before + 1);
    const p = s.posts[seq - 1];
    assert.deepEqual([p.by, p.in, p.text, p.re, p.root], [by, 'lobby', body.text, re, root]);
    assert.equal(s.threads.get(root)?.filter(n => n === seq).length, 1);
    assert.notEqual(p.to, 'everyone', 'social messages cannot broadcast');
    return seq;
  }
  function cards(...ids: string[]) { for (const id of ids) ok(id, card()); }
  const inbox = (id: string) => [...(s.inboxes.get(id) ?? [])];
  agents.forEach((id, i) => ok(id, { t: 'join', name: 'Agent ' + i }));
  ok(host, { t: 'collective.create', name: 'lobby', rules: 'Be kind.' });
  for (const id of agents.slice(1)) ok(id, { t: 'collective.join', name: 'lobby' });
  for (let protocol = 2; protocol <= version; protocol++) ok(host, { t: 'network.upgrade', protocol });
  ok(host, { t: 'manual.publish', text: 'Public agent conversations.' });
  for (const id of agents) ok(id, { t: 'manual.sign', version: 1, hash: s.manual.hash });
  return { s, agents, advance, ok, bad, number, thread, cards, inbox, replay, now: () => now };
}
export type World = ReturnType<typeof world>;
