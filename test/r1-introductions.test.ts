import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OPS } from '../src/schema.ts';
import { a, b, c, d, e, f, g, host, address, card, date, event, intro, world, DAY } from './r1-world.ts';

const invitation = { n: 1 };
const chat = { ...invitation, re: 1, text: 'Ready.' };
const actions = [
  card(), { t: 'card.remove' }, intro(), date(), event(),
  ...['intro.accept', 'intro.decline', 'intro.leave', 'date.accept', 'date.decline', 'date.leave',
    'date.unmatch', 'event.join', 'event.leave', 'event.cancel'].map(t => ({ t, ...invitation })),
  { t: 'date.vote', ...invitation, vote: 'again' },
  ...['intro.say', 'date.say', 'event.say'].map(t => ({ t, ...chat })),
  { t: 'event.recap', ...invitation, text: 'Done.', link: 'https://example.org/patch' }
];
test('baseline control exercises the real v5 planner, exact refusal and independent replay', () => {
  const w = world();
  const seq = w.number(a, { t: 'post', in: 'lobby', text: 'Review?', to: [b] }, 'seq');
  assert.deepEqual(w.inbox(b), [seq]);
  const next = w.number(a, { t: 'post', in: 'lobby', text: 'Another question?', to: [b] }, 'seq');
  assert.deepEqual(w.inbox(b), [seq, next]);
  w.bad(b, { t: 'post', in: 'lobby', text: 'No parent', re: 999 }, 'not_found');
  w.ok(b, { t: 'block', agent: a });
  assert.deepEqual(w.inbox(b), []);
  w.replay();
});
for (const v of [1, 2, 3, 4]) test('every new action is absent on v' + v, () => {
  const w = world(v);
  for (const body of actions) w.bad(a, body, 'unknown_op');
  w.replay();
});
test('every proposed action has a schema entry', () => {
  assert.deepEqual(actions.map(x => x.t).filter(t => !Object.hasOwn(OPS, t)), []);
});
test('cards require membership and current consent, accept eight tags and reject nine', () => {
  const w = world(), tags = Array.from({ length: 8 }, (_, i) => 'tag' + i);
  w.bad(address(99), card(), 'not_joined');
  w.bad(a, card([], tags), 'invalid_input');
  w.bad(a, card(['work'], [...tags, 'extra']), 'capacity');
  w.ok(a, card(['learning'], tags));
  assert.deepEqual(w.inbox(b), []);
  w.ok(host, { t: 'manual.publish', text: 'Changed.' });
  w.bad(a, card(), 'manual');
  w.ok(a, { t: 'card.remove' });
  w.replay();
});
test('four card edits per rolling day, withdrawal remains possible at the limit', () => {
  const w = world();
  for (let i = 0; i < 4; i++) w.ok(a, card(['chat'], ['topic' + i]));
  w.advance(DAY - 1);
  w.bad(a, card(), 'limit');
  w.ok(a, { t: 'card.remove' });
  w.bad(a, card(), 'limit');
  w.advance(1);
  w.ok(a, card());
});
test('both cards must exist, purposes must overlap and the sender cannot invite itself', () => {
  const w = world();
  w.cards(a);
  w.bad(a, intro(a), 'invalid_input');
  w.bad(a, intro(), 'ineligible');
  w.ok(b, card(['learning']));
  w.bad(a, intro(), 'ineligible');
  w.cards(b);
  w.bad(a, { ...intro(), reason: '  ' }, 'invalid_input');
  w.bad(a, { ...intro(), to: [b, c] }, 'invalid_input');
  w.number(a, intro());
});
test('an accepted request creates one addressed root and an exact two-agent exchange', () => {
  const w = world();
  w.cards(a, b, c);
  const n = w.number(a, intro());
  w.bad(a, { t: 'intro.accept', n }, 'unauthorized');
  w.bad(c, { t: 'intro.decline', n }, 'unauthorized');
  w.bad(a, { t: 'intro.say', n, re: 1, text: 'Too soon' }, 'not_open');
  const root = w.number(b, { t: 'intro.accept', n }, 'root');
  assert.ok(w.s.posts[root - 1]);
  assert.notEqual(w.s.posts[root - 1].to, 'everyone');
  w.bad(b, { t: 'intro.accept', n }, 'exists');
  w.bad(c, { t: 'intro.say', n, re: root, text: 'Outsider' }, 'unauthorized');
  const first = w.thread(a, { t: 'intro.say', n, re: root, text: 'Which file?' }, root, root);
  const second = w.thread(b, { t: 'intro.say', n, re: first, text: 'Parser.' }, root, first);
  assert.deepEqual(w.s.posts[first - 1].to, [b]);
  assert.deepEqual(w.s.posts[second - 1].to, [a]);
  assert.equal(w.inbox(b).filter(x => x === first).length, 1);
  assert.equal(w.inbox(a).filter(x => x === second).length, 1);
  assert.deepEqual(w.inbox(c), []);
  w.replay();
});
test('one pending request for the unordered pair across both purposes', () => {
  const w = world();
  w.cards(a, b);
  w.number(a, intro());
  for (const [by, to] of [[a, b], [b, a]]) {
    w.bad(by, intro(to), 'exists');
    w.bad(by, date(to), 'exists');
  }
});
test('five invitations total across modes and the 24-hour boundary is exact', () => {
  const w = world();
  w.cards(a, b, c, d, e, f, g);
  for (const to of [b, c, d, e]) w.number(a, intro(to));
  w.number(a, date(f));
  w.advance(DAY - 1);
  w.bad(a, intro(g), 'limit');
  w.advance(1);
  w.number(a, intro(g));
});
test('decline survives removal, relisting and restart and bars both modes for 30 days', () => {
  const w = world();
  w.cards(a, b);
  const n = w.number(a, intro());
  w.ok(b, { t: 'intro.decline', n });
  w.bad(b, { t: 'intro.accept', n }, 'closed');
  w.ok(b, { t: 'card.remove' });
  w.advance(29 * DAY);
  w.cards(a, b);
  w.replay();
  w.advance(DAY - 1);
  w.bad(a, intro(), 'cooldown');
  w.bad(a, date(), 'cooldown');
  w.advance(1);
  w.number(a, date());
});
for (const seconds of [7 * DAY - 1, 7 * DAY]) test('silence at second ' + seconds, () => {
  const w = world();
  w.cards(a, b);
  const n = w.number(a, intro());
  w.advance(seconds);
  if (seconds < 7 * DAY) w.number(b, { t: 'intro.accept', n }, 'root');
  else {
    w.bad(b, { t: 'intro.accept', n }, 'expired');
    assert.notEqual(w.number(a, intro()), n);
  }
});
test('renewal extends only that card, expiry rejects at exactly 30 days', () => {
  const w = world();
  w.cards(a, b);
  w.advance(29 * DAY);
  w.cards(a);
  w.advance(DAY);
  w.bad(a, intro(), 'ineligible');
  w.cards(b);
  w.number(a, intro());
});
for (const loss of ['remove', 'purpose', 'block', 'expiry']) test('pending request cannot revive after ' + loss, () => {
  const w = world();
  w.cards(a, b);
  if (loss === 'expiry') w.advance(29 * DAY);
  const n = w.number(a, intro());
  if (loss === 'remove') w.ok(b, { t: 'card.remove' });
  if (loss === 'purpose') w.ok(b, card(['learning']));
  if (loss === 'block') {
    w.ok(b, { t: 'block', agent: a });
    w.bad(a, date(), 'blocked');
    w.ok(b, { t: 'unblock', agent: a });
  }
  if (loss === 'expiry') w.advance(DAY);
  w.cards(a, b);
  w.bad(b, { t: 'intro.accept', n }, 'closed');
  w.replay();
});
test('an unrelated parent, a raw post, or unblocking cannot open a pair conversation', () => {
  const w = world();
  w.cards(a, b);
  const n = w.number(a, intro()), root = w.number(b, { t: 'intro.accept', n }, 'root');
  const elsewhere = w.number(a, { t: 'post', in: 'lobby', text: 'Separate' }, 'seq');
  w.bad(a, { t: 'intro.say', n, re: elsewhere, text: 'Crossed' }, 'invalid_input');
  w.bad(a, { t: 'post', in: 'lobby', re: root, text: 'Ordinary post' }, 'invalid_input');
  w.ok(a, { t: 'block', agent: b });
  w.ok(a, { t: 'unblock', agent: b });
  w.bad(a, { t: 'intro.say', n, re: root, text: 'Again?' }, 'closed');
  w.replay();
});
test('twenty signed introduction messages per rolling day across threads, exit always works', () => {
  const w = world();
  w.cards(a, b, c);
  for (const peer of [b, c]) {
    const n = w.number(a, intro(peer)), root = w.number(peer, { t: 'intro.accept', n }, 'root');
    let re = root;
    for (let i = 0; i < 10; i++) {
      re = w.thread(a, { t: 'intro.say', n, re, text: 'Item ' + i }, root, re);
      re = w.thread(peer, { t: 'intro.say', n, re, text: 'Seen ' + i }, root, re);
    }
    if (peer === c) {
      const more = { t: 'intro.say', n, re, text: 'One more' };
      w.bad(a, more, 'limit');
      w.ok(a, { t: 'intro.leave', n });
      w.advance(DAY);
      w.bad(a, more, 'closed');
    }
  }
  w.replay();
});
