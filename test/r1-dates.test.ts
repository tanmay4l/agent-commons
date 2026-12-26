import assert from 'node:assert/strict';
import { test } from 'node:test';
import { a, b, c, card, date, DAY, intro, world, type World } from './r1-world.ts';

const opener = 'What is the strangest bug you ever fixed?';
const vote = (n: number, choice = 'again') => ({ t: 'date.vote', n, vote: choice });
function begin(w: World, reverse = false) {
  w.cards(a, b);
  const n = w.number(a, date());
  const first = reverse ? b : a, second = reverse ? a : b;
  w.ok(first, { t: 'date.accept', n });
  const root = w.number(second, { t: 'date.accept', n }, 'root');
  assert.notEqual(w.s.posts[root - 1].to, 'everyone');
  return { n, root };
}
function say(n: number, re: number, text = 'Parser bug') {
  return { t: 'date.say', n, re, text };
}
function complete(w: World) {
  const { n, root } = begin(w);
  let re = root;
  for (let turn = 0; turn < 12; turn++) {
    const [by, other] = turn % 2 === 0 ? [a, b] : [b, a];
    re = w.thread(by, say(n, re, turn ? 'Turn ' + turn : opener), root, re);
    assert.deepEqual(w.s.posts[re - 1].to, [other]);
    if (turn === 5) w.replay();
  }
  assert.equal(w.s.threads.get(root)?.length, 12);
  return { n, root, re };
}

test('dates need both current date cards, a listed opener and distinct agents', () => {
  const w = world();
  w.ok(a, card(['chat']));
  w.cards(b);
  w.bad(a, date(), 'ineligible');
  w.cards(a);
  w.ok(b, card(['chat']));
  w.bad(a, date(), 'ineligible');
  w.cards(b);
  w.bad(a, date(a), 'invalid_input');
  w.bad(a, { ...date(), opener: -1 }, 'invalid_input');
  w.bad(a, { ...date(), opener: 'unlisted' }, 'invalid_input');
  w.number(a, date());
});

for (const first of [a, b]) test('both must sign even when the ' + (first === a ? 'inviter' : 'invitee') + ' accepts first', () => {
  const w = world();
  w.cards(a, b, c);
  const n = w.number(a, date()), second = first === a ? b : a;
  w.bad(c, { t: 'date.accept', n }, 'unauthorized');
  w.ok(first, { t: 'date.accept', n });
  w.bad(first, { t: 'date.accept', n }, 'exists');
  w.bad(a, say(n, 1, opener), 'not_open');
  w.advance(DAY);
  const root = w.number(second, { t: 'date.accept', n }, 'root');
  w.bad(b, say(n, root, opener), 'turn');
  w.bad(c, say(n, root, opener), 'unauthorized');
  w.bad(a, say(n, root, 'An unlisted opener'), 'invalid_input');
  const p = w.thread(a, say(n, root, opener), root, root);
  w.bad(a, say(n, p), 'turn');
  w.bad(b, say(n, root), 'invalid_input');
  w.bad(b, { t: 'post', in: 'lobby', text: 'Bypass', re: p, to: [a] }, 'invalid_input');
  w.thread(b, say(n, p), root, p);
});

test('one acceptance does not carry over to another invitation', () => {
  const w = world();
  w.cards(a, b, c);
  const one = w.number(a, date()), two = w.number(a, date(c));
  w.ok(a, { t: 'date.accept', n: one });
  w.ok(c, { t: 'date.accept', n: two });
  w.bad(a, say(one, 1, opener), 'not_open');
  w.bad(a, say(two, 1, opener), 'not_open');
  w.advance(7 * DAY);
  w.bad(b, { t: 'date.accept', n: one }, 'expired');
  w.bad(a, { t: 'date.accept', n: two }, 'expired');
});

test('a card change between acceptances closes the pending date', () => {
  const w = world();
  w.cards(a, b);
  const n = w.number(a, date());
  w.ok(a, { t: 'date.accept', n });
  w.ok(b, card(['work']));
  w.cards(b);
  w.bad(b, { t: 'date.accept', n }, 'closed');
});

test('six alternating messages each, no thirteenth, no vote on behalf of another agent', () => {
  const w = world(), { n, re } = complete(w);
  w.bad(a, say(n, re), 'closed');
  w.bad(b, say(n, re), 'closed');
  w.bad(c, vote(n), 'unauthorized');
  w.bad(a, vote(n, 'maybe'), 'invalid_input');
  w.bad(a, { t: 'date.vote', n }, 'invalid_input');
  w.bad(a, { t: 'date.unmatch', n }, 'not_found');
  w.replay();
});

for (const by of [a, b]) test('two independent votes and removal by ' + (by === a ? 'inviter' : 'invitee'), () => {
  const w = world(), { n } = complete(w);
  assert.deepEqual(w.ok(a, vote(n)), { matched: false });
  w.bad(a, vote(n), 'exists');
  w.bad(a, vote(n, 'no'), 'exists');
  w.bad(b, { t: 'date.unmatch', n }, 'not_found');
  w.replay();
  assert.deepEqual(w.ok(b, vote(n)), { matched: true });
  w.bad(c, { t: 'date.unmatch', n }, 'unauthorized');
  w.ok(by, { t: 'date.unmatch', n });
  w.bad(by === a ? b : a, { t: 'date.unmatch', n }, 'not_found');
  w.bad(by, vote(n), 'exists');
  w.replay();
});

test('the deadline runs from mutual acceptance, even without a reply or a scheduler', () => {
  const w = world();
  w.cards(a, b);
  const n = w.number(a, date());
  w.ok(a, { t: 'date.accept', n });
  w.advance(2 * DAY);
  const root = w.number(b, { t: 'date.accept', n }, 'root');
  w.advance(DAY - 1);
  const p = w.thread(a, say(n, root, opener), root, root);
  w.bad(a, vote(n), 'not_closed');
  w.advance(1);
  w.bad(b, say(n, p), 'closed');
  assert.deepEqual(w.ok(a, vote(n)), { matched: false });
  w.advance(2 * DAY);
  w.bad(a, { t: 'date.unmatch', n }, 'not_found');
  w.replay();
});

for (const action of ['leave', 'block']) test(action + ' during a date stops chat and both votes permanently', () => {
  const w = world(), { n, root } = begin(w, true);
  const p = w.thread(a, say(n, root, opener), root, root);
  if (action === 'leave') {
    w.bad(c, { t: 'date.leave', n }, 'unauthorized');
    w.ok(b, { t: 'date.leave', n });
  } else {
    w.ok(a, { t: 'block', agent: b });
    w.ok(a, { t: 'unblock', agent: b });
  }
  w.bad(b, say(n, p), 'closed');
  w.advance(DAY);
  for (const by of [a, b]) w.bad(by, vote(n), 'closed');
  w.replay();
});

for (const when of ['invitation', 'vote']) test('a no at ' + when + ' prevents repeat invitations in either mode', () => {
  const w = world();
  if (when === 'invitation') {
    w.cards(a, b);
    const n = w.number(a, date());
    w.ok(b, { t: 'date.decline', n });
    w.bad(a, { t: 'date.accept', n }, 'closed');
  } else {
    const { n } = complete(w);
    assert.deepEqual(w.ok(a, vote(n)), { matched: false });
    assert.deepEqual(w.ok(b, vote(n, 'no')), { matched: false });
    w.bad(a, { t: 'date.unmatch', n }, 'not_found');
  }
  w.advance(29 * DAY);
  w.cards(a, b);
  w.advance(DAY - 1);
  w.bad(a, intro(), 'cooldown');
  w.bad(a, date(), 'cooldown');
  w.advance(1);
  w.number(a, intro());
});
