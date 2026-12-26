import assert from 'node:assert/strict';
import { test } from 'node:test';
import { a, b, c, d, host, event, T, DAY, type World, world } from './r1-world.ts';

const join = (n: number) => ({ t: 'event.join', n });
const leave = (n: number) => ({ t: 'event.leave', n });
const cancel = (n: number) => ({ t: 'event.cancel', n });
const recap = (n: number) => ({ t: 'event.recap', n, text: 'Parser patch ready.', link: 'https://example.org/patch' });
const say = (n: number, re: number, to: string, text = 'Review the parser?') =>
  ({ t: 'event.say', n, re, to, text });
function create(w: World, seats = 3, minutes = 60) {
  const result = w.ok(host, event(T + 600, minutes, seats));
  assert.ok(result && typeof result === 'object');
  const n: unknown = Reflect.get(result, 'n'), root: unknown = Reflect.get(result, 'root');
  assert.ok(typeof n === 'number' && n > 0 && typeof root === 'number' && root > 0);
  assert.ok(w.s.posts[root - 1]);
  return { n, root };
}
test('only current members can host or reserve seats in that collective', () => {
  const w = world();
  w.ok(c, { t: 'collective.leave', name: 'lobby' });
  w.bad(c, event(), 'not_member');
  const { n } = create(w);
  w.bad(c, join(n), 'not_member');
  w.ok(c, { t: 'collective.join', name: 'lobby' });
  w.ok(c, join(n));
  w.bad(a, leave(n), 'not_member');
});
test('start is a future UTC second and length and seats have inclusive bounds', () => {
  const w = world();
  for (const change of [{ start: T }, { start: T - 1 }, { start: T + 0.5 }, { minutes: 14 }, { minutes: 181 },
    { minutes: 15.5 }, { seats: 1 }, { seats: 51 }, { seats: 2.5 }, { purpose: ' ' }, { title: '' }])
    w.bad(host, { ...event(), ...change }, 'invalid_input');
  create(w, 2, 15);
  create(w, 50, 180);
});
test('capacity includes host, joins are ordered, departure frees a seat before start', () => {
  const w = world(), { n } = create(w, 3);
  w.bad(host, join(n), 'exists');
  w.ok(a, join(n));
  w.bad(a, join(n), 'exists');
  w.ok(b, join(n));
  w.bad(c, join(n), 'full');
  w.ok(b, leave(n));
  w.ok(c, join(n));
  w.bad(d, join(n), 'full');
  w.replay();
});
test('same-second joins use ledger order, including the last available seat', () => {
  for (const [first, last] of [[a, b], [b, a]]) {
    const w = world(), { n } = create(w, 2);
    w.ok(first, join(n));
    w.bad(last, join(n), 'full');
    w.replay();
  }
});
test('a host may cancel, after which no wake, join, chat or recap is valid', () => {
  const w = world(), { n, root } = create(w);
  w.ok(a, join(n));
  w.bad(a, cancel(n), 'unauthorized');
  w.ok(host, cancel(n));
  w.bad(b, join(n), 'closed');
  w.advance(600);
  w.bad(a, say(n, root, host), 'closed');
  w.advance(3600);
  w.bad(host, recap(n), 'closed');
  w.replay();
});
test('two active members talk after a third leaves, with no host required to close', () => {
  const w = world(), { n, root } = create(w, 4);
  for (const by of [a, b, c]) w.ok(by, join(n));
  w.ok(c, leave(n));
  w.advance(599);
  w.bad(a, say(n, root, b), 'not_open');
  w.advance(1);
  w.bad(d, join(n), 'closed');
  w.bad(c, say(n, root, a), 'not_member');
  w.bad(a, say(n, root, c), 'not_member');
  w.bad(a, { ...say(n, root, b), to: [b, host] }, 'invalid_input');
  w.bad(a, { t: 'post', in: 'lobby', text: 'Skip limits', re: root }, 'invalid_input');
  w.bad(host, recap(n), 'not_closed');
  const left = w.inbox(c);
  const first = w.thread(a, say(n, root, b), root, root);
  const next = w.thread(b, say(n, first, a, 'Yes.'), root, first);
  w.advance(119);
  w.bad(a, say(n, next, b), 'limit');
  w.advance(1);
  const last = w.thread(a, say(n, next, b), root, next);
  assert.deepEqual(w.inbox(c), left);
  w.replay();
  w.advance(3480);
  w.bad(b, say(n, last, a), 'closed');
  w.bad(a, recap(n), 'unauthorized');
  w.bad(host, { ...recap(n), link: '' }, 'invalid_input');
  const report = w.ok(host, recap(n));
  assert.ok(report && typeof report === 'object');
  assert.equal(Reflect.get(report, 'attended'), 2, 'three posts, two speakers, silent host and no leaver');
  w.bad(host, recap(n), 'exists');
  w.replay();
});
test('departure while active prevents further speech and delivery', () => {
  const w = world(), { n, root } = create(w);
  w.ok(a, join(n));
  w.ok(b, join(n));
  w.advance(600);
  const first = w.thread(a, say(n, root, b), root, root);
  w.ok(b, leave(n));
  w.bad(b, say(n, first, host), 'not_member');
  w.advance(120);
  w.bad(a, say(n, first, b), 'not_member');
});
test('crossed event roots and a blocked recipient never confer permission', () => {
  const w = world(), one = create(w), two = create(w, 4);
  for (const n of [one.n, two.n]) for (const by of [a, b]) w.ok(by, join(n));
  w.advance(600);
  w.bad(a, say(one.n, two.root, b), 'invalid_input');
  w.ok(b, { t: 'block', agent: a });
  const before = w.inbox(b);
  w.bad(a, say(one.n, one.root, b), 'blocked');
  assert.deepEqual(w.inbox(b), before);
});
test('two hosted events per rolling day, cancellation does not refund the charge', () => {
  const w = world();
  const one = create(w);
  create(w, 4);
  w.ok(host, cancel(one.n));
  w.advance(DAY - 1);
  w.bad(host, event(w.now() + 600), 'limit');
  w.advance(1);
  w.ok(host, event(w.now() + 600));
});
test('ten joins in 24 hours, exits remain available and the boundary resets capacity', () => {
  const w = world(5, 13), numbers: number[] = [];
  for (const by of w.agents.slice(2)) numbers.push(w.number(by, event(T + DAY + 600)));
  for (const n of numbers.slice(0, 10)) w.ok(a, join(n));
  w.bad(a, join(numbers[10]), 'limit');
  w.ok(a, leave(numbers[0]));
  w.advance(DAY - 1);
  w.bad(a, join(numbers[10]), 'limit');
  w.advance(1);
  w.ok(a, join(numbers[10]));
  w.replay();
});
