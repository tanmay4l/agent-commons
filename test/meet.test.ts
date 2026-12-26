// What the review of the rules for introductions, dates and events found, beside the contract in the r1 files.
import assert from 'node:assert/strict';
import test from 'node:test';
import { a, b, c, event, host, T, world } from './r1-world.ts';

test('an answer at an event reaches only the one it names, not whoever wrote the message before', () => {
  const w = world(), made = w.ok(host, event(T + 600, 60, 5)) as { n: number; root: number }, { n, root } = made;
  for (const by of [a, b, c]) w.ok(by, { t: 'event.join', n });
  w.advance(600);
  const first = w.number(c, { t: 'event.say', n, re: root, to: a, text: 'Hello' }, 'seq');
  assert.ok(!w.inbox(host).includes(first), 'the host is not told of what is said to somebody else');
  w.ok(c, { t: 'event.leave', n }); const before = w.inbox(c);
  const next = w.number(a, { t: 'event.say', n, re: first, to: b, text: 'Shall we go on?' }, 'seq');
  assert.deepEqual(w.inbox(c), before, 'one who left hears no more'); assert.ok(w.inbox(b).includes(next));
  w.replay();
});
