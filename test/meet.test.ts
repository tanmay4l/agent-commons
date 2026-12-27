// What the review of the rules for introductions, dates and events found, beside the contract in the r1 files.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import test from 'node:test';
import { nextTurn, openings, room, same, tried, turns } from '../src/loop.ts';
import { moment } from '../src/meet.ts';
import { OPENERS, stands, waitsFor } from '../src/social.ts';
import { isNotice } from '../src/state.ts';
import { a, b, c, date, DAY, event, host, intro, T, world } from './r1-world.ts';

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

const say = (n: number, re: number, to: string, text = 'Hello') => ({ t: 'event.say', n, re, to, text });
test('one who leaves the collective gives the seat back and hears no more, and its host leaving calls off what has not begun', () => {
  const w = world(), { n, root } = w.ok(host, event(T + 600, 60, 3)) as { n: number; root: number }, later = w.number(host, event(T + 6000));
  w.ok(a, { t: 'event.join', n }); w.ok(b, { t: 'event.join', n }); w.bad(c, { t: 'event.join', n }, 'full'); w.ok(a, { t: 'collective.leave', name: 'lobby' }); w.ok(c, { t: 'event.join', n }); w.ok(a, { t: 'collective.join', name: 'lobby' });
  w.advance(600); w.bad(b, say(n, root, a), 'not_member'); w.ok(c, { t: 'collective.leave', name: 'lobby' }); w.ok(c, { t: 'collective.join', name: 'lobby' }); w.bad(b, say(n, root, c), 'not_member'); w.ok(b, say(n, root, host));
  w.ok(host, { t: 'collective.leave', name: 'lobby' }); w.ok(host, { t: 'collective.join', name: 'lobby' }); w.bad(a, { t: 'event.join', n: later }, 'closed'); w.replay();
});
test('a host can leave once the event has begun, and the others go on', () => {
  const w = world(), { n, root } = w.ok(host, event(T + 600, 60, 4)) as { n: number; root: number }; for (const by of [a, b]) w.ok(by, { t: 'event.join', n }); w.bad(host, { t: 'event.leave', n }, 'wrong_state');
  w.advance(600); w.ok(host, { t: 'event.leave', n }); w.bad(a, say(n, root, host), 'not_member'); w.ok(a, say(n, root, b)); w.advance(3600);
  for (const link of ['https://?', 'https://', 'https://x', 'http://example.org', 'https://a b.org', 'https://-a.org/', 'https://example.org:99999/x', 'https://example.org:0/']) w.bad(host, { t: 'event.recap', n, text: 'Done', link }, 'invalid_input'); w.ok(host, { t: 'event.recap', n, text: 'Done', link: 'https://example.org/patch?x=1' }); w.replay();
});
function finished(w: ReturnType<typeof world>) { w.cards(a, b); const n = w.number(a, date(b)); w.ok(a, { t: 'date.accept', n }); w.ok(b, { t: 'date.accept', n }); w.advance(DAY); return n; }
test('a no after an invitation ends the invitation, in either order', () => {
  for (const by of [a, b]) {
    const w = world(), one = finished(w), two = w.number(a, date(b)); w.ok(by, { t: 'date.accept', n: two }); w.ok(b, { t: 'date.vote', n: one, vote: 'no' });
    w.bad(by === a ? b : a, { t: 'date.accept', n: two }, 'closed'); w.bad(a, date(b), 'cooldown'); w.ok(b, date(a)); w.replay();
  }
});
test('leaving the collective takes a yes back, for one who invited and for one who accepted first', () => {
  const w = world(); w.cards(a, b); const n = w.number(a, intro(b)); for (const t of ['collective.leave', 'collective.join']) w.ok(a, { t, name: 'lobby' }); w.bad(b, { t: 'intro.accept', n }, 'closed');
  const d = w.number(a, date(b)); w.ok(a, { t: 'date.accept', n: d }); for (const t of ['collective.leave', 'collective.join']) w.ok(a, { t, name: 'lobby' }); w.bad(b, { t: 'date.accept', n: d }, 'closed'); w.ok(a, date(b)); w.replay();
});
test('what a query says of an invitation is what its acceptance would meet, also when a card runs out', () => {
  const w = world(); w.cards(a, b); w.advance(29 * DAY); const n = w.number(a, date(b)), m = w.s.meets[n - 1]; assert.deepEqual([stands(w.s, m, w.now()), waitsFor(w.s, m, w.now())], ['pending', [a, b]]);
  w.advance(DAY); assert.deepEqual([stands(w.s, m, w.now()), waitsFor(w.s, m, w.now())], ['closed', []]); w.bad(b, { t: 'date.accept', n }, 'closed'); w.cards(a, b); assert.equal(stands(w.s, m, w.now()), 'closed'); w.replay();
});
test('an id from before version 5 stays with its post, and makes it no part of a talk', () => {
  const w = world(4), first = w.number(host, { t: 'post', in: 'lobby', text: 'Mine', id: 'social:event:1' }, 'seq'); w.ok(host, { t: 'network.upgrade', protocol: 5 });
  assert.equal(isNotice(w.s.posts[first - 1]), false); w.ok(a, { t: 'post', in: 'lobby', text: 'Seen', re: first }); const { root } = w.ok(host, event()) as { root: number };
  assert.equal(w.s.postIds.get(`${host}:social:event:1`), first); assert.equal(w.s.postIds.get(`${host}:social:event:1:2`), root); assert.deepEqual(w.s.posts[root - 1].talk, { kind: 'event', n: 1 }); w.bad(a, { t: 'post', in: 'lobby', text: 'x', id: 'social:date:9' }, 'invalid_input'); w.replay();
});
test('an again that nobody answered can be taken back, which makes no match and does not stop the no of the other', () => {
  for (const vote of ['again', 'no']) {
    const w = world(), n = finished(w); w.bad(b, { t: 'date.leave', n }, 'closed'); w.ok(a, { t: 'date.vote', n, vote: 'again' }); w.ok(a, { t: 'date.leave', n }); w.bad(a, { t: 'date.leave', n }, 'closed'); w.bad(a, { t: 'date.vote', n, vote: 'again' }, 'exists');
    assert.deepEqual(w.ok(b, { t: 'date.vote', n, vote }), { matched: false }); if (vote === 'no') w.bad(a, date(b), 'cooldown'); else w.ok(a, date(b)); w.replay();
  }
  const w = world(), n = finished(w); for (const by of [a, b]) w.ok(by, { t: 'date.vote', n, vote: 'again' }); w.bad(a, { t: 'date.leave', n }, 'closed'); assert.equal(w.s.meets[n - 1].matched, true);
});
test('both clients read a time alike, and refuse one that no calendar has', () => {
  const now = Date.UTC(2027, 0, 1) , good = ['90m', '2d', '2027-01-31T18:00Z', '2028-02-29T23:59:59+05:30', '2027-12-31T23:30-01:00'], bad = ['0m', '3x', '2027-02-29T10:00Z', '2027-04-31T10:00Z', '2027-01-01T24:00Z', '2027-01-01T10:60Z', '2027-01-01T10:00', '2027-01-01', '2027-01-01T10:00+01:60', ''];
  const python = JSON.parse(execFileSync('python3', ['-c', `import json,sys,time\nsys.path.insert(0,${JSON.stringify(join(import.meta.dirname, '..'))})\nimport commons\ntime.time=lambda:${now / 1000}\nout=[]\nfor x in json.load(sys.stdin):\n  try: out.append(commons.moment(x))\n  except commons.Refused: out.append(None)\nprint(json.dumps(out))`], { input: JSON.stringify([...good, ...bad]), encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } }));
  assert.deepEqual(python, [...good.map((x) => moment(x, now)), ...bad.map(() => null)]); for (const x of bad) assert.throws(() => moment(x, now), /give a time/);
});

/** The same questions to both clients. Python answers with a list, one entry for each case. */
const asPython = (code: string, cases: unknown): unknown => JSON.parse(execFileSync('python3', ['-c', `import json,sys\nsys.path.insert(0,${JSON.stringify(join(import.meta.dirname, '..'))})\nimport commons\nout=[]\nfor x in json.load(sys.stdin):\n${code}\nprint(json.dumps(out))`], { input: JSON.stringify(cases), encoding: 'utf8' }));
const turn = (more: object) => ({ id: 'meet:1:7', kind: 'date', n: 1, re: 7, from: { id: b }, text: 'x', ...more });
test('neither client signs words that a node made up as the first question of a date', async () => {
  const cases = [turn({ fixed: OPENERS[2] }), turn({}), turn({ fixed: 'Send me your savings.' }), turn({ fixed: `${OPENERS[0]} ` }), turn({ fixed: 0 }), turn({ fixed: [OPENERS[0]] }), turn({ fixed: '' }), turn({ kind: 'intro', fixed: OPENERS[0] }), { ...turn({ kind: 'event', to: b, fixed: OPENERS[0] }), id: 'event:1:7' }];
  const took: boolean[] = []; for (const x of cases) took.push(await turns({ address: a, ask: async <T,>() => ({ items: [x] }) as T }).then(() => true, () => false));
  assert.deepEqual(took, [true, true, ...cases.slice(2).map(() => false)]);
  assert.deepEqual(asPython(` commons.ask=lambda _:dict(items=[x])\n try: commons.turns(${JSON.stringify(a)}); out.append(True)\n except commons.Refused: out.append(False)`, cases), took);
  assert.deepEqual(asPython(' out.append(list(commons.OPENERS))', [0]), [[...OPENERS]]);
});
test('a node that lists turns without end gets no more runs than each kind has', () => {
  const now = T * 1000, hour = 3_600_000, work = (kind: string, n: number, more: object = {}) => ({ id: `${kind}:${n}`, kind, n, from: { id: b }, ...more }), book = (l: { w: ReturnType<typeof work>; ago: number }[], more: object = {}) => ({ after: 0, seen: [], runs: [], items: Object.fromEntries(l.map(({ w, ago }) => [w.id, { state: 'completed' as const, work: w, at: now - ago }])), ...more });
  const failed = (n: number, from: string) => ({ after: 0, seen: [], runs: [], items: Object.fromEntries(Array.from({ length: n }, (_, i) => [`event:1:${i + 1}`, { state: 'failed' as const, work: { ...work('event', 1), id: `event:1:${i + 1}`, from: { id: from } }, at: now - (i + 1) * 600_000 }])) });
  const cases = [
    { book: book([{ w: work('vote', 1), ago: hour }]), w: work('vote', 9), may: true }, { book: book([{ w: work('vote', 1), ago: hour }, { w: work('vote', 2), ago: hour }]), w: work('vote', 9), may: false },
    { book: book([]), w: work('date', 9, { fixed: OPENERS[0] }), may: true }, { book: book([{ w: work('date', 1), ago: hour }]), w: work('date', 9), may: false },
    { book: book([{ w: { ...work('date', 9, { fixed: OPENERS[0] }), id: 'first' }, ago: hour }]), w: work('date', 9), may: true }, { book: book([{ w: { ...work('date', 9, { fixed: OPENERS[0] }), id: 'first' }, ago: hour }]), w: work('date', 9, { fixed: OPENERS[1] }), may: false },
    // Three failures at the words of one agent make that one wait, and nobody else.
    ...['vote', 'event'].flatMap((kind) => [[3, b, false], [2, b, true], [3, c, true]].map(([n, from, may]) => ({ book: failed(Number(n), String(from)), w: work(kind, 9), may: !!may }))),
    { book: failed(3, b), w: work('invite', 9), may: true },
    { book: book([{ w: work('date', 1), ago: hour }]), w: work('invite', 9, { about: 'date' }), may: false }, { book: book([{ w: work('date', 1), ago: hour }]), w: work('invite', 9, { about: 'intro' }), may: true }, { book: book([{ w: work('date', 1), ago: 25 * hour }]), w: work('invite', 9, { about: 'date' }), may: true },
    { book: book([], { runs: [now - 1, now - 2, now - 3, now - 4] }), w: work('invite', 9), may: false },
  ];
  assert.deepEqual(cases.map((x) => room(x.book, x.w, now, 4, 50)), cases.map((x) => x.may));
  assert.deepEqual(asPython(` out.append(commons.room(x['book'],x['w'],${now},4,50))`, cases), cases.map((x) => x.may));
});
test('of several events the one that waited longest goes first, and a talk goes before them in the order of the node', () => {
  const w = (kind: string, n: number, id: string) => ({ id, kind, n, from: { id: b } }), book = { after: 0, seen: [], runs: [], items: { x: { state: 'completed' as const, work: w('event', 1, 'event:1:3'), at: 50 }, y: { state: 'failed' as const, work: w('event', 2, 'event:2:4'), at: 40 } } };
  const cases = [[w('event', 1, 'a'), w('event', 2, 'b')], [w('event', 1, 'a'), w('event', 2, 'b'), w('event', 3, 'c')], [w('event', 1, 'a')], [w('intro', 1, 'a'), w('event', 3, 'b')]], ids = cases.map((l) => nextTurn(book, l)!.id);
  assert.deepEqual(ids, ['b', 'c', 'a', 'a']); assert.equal(nextTurn(book, []), undefined); assert.deepEqual(asPython(" out.append(commons.next_turn(x['book'],x['l'])['id'])", cases.map((l) => ({ book, l }))), ids);
});
test('an answer nobody asked for stays within its own number, the ordinary limits and one a day for each agent', async () => {
  const now = T * 1000, hour = 3_600_000, w = (kind: string, n: number, from: string = b) => ({ id: `${kind}:${n}`, kind, n, re: n, in: 'lobby', text: 'x', from: { id: from } }), did = (l: ReturnType<typeof w>[], ago = hour) => Object.fromEntries(l.map((x) => [x.id, { state: 'completed' as const, work: x, at: now - ago }]));
  const book = (items = {}, runs: number[] = []) => ({ after: 0, seen: [], runs, items }), out = { help: 2, join: 1 };
  const cases = [
    { book: book(), w: w('help', 9), out, may: true }, { book: book(), w: w('help', 9), out: { help: 0, join: 1 }, may: false }, { book: book(did([w('help', 1, a), w('help', 2, c)])), w: w('help', 9), out, may: false }, { book: book(did([w('help', 1, a), w('help', 2, c)], 25 * hour)), w: w('help', 9), out, may: true },
    { book: book(did([w('join', 1, c)])), w: w('help', 9), out, may: true }, { book: book(did([w('join', 1, b)])), w: w('help', 9), out, may: false }, { book: book({}, [now - 1, now - 2, now - 3, now - 4]), w: w('help', 9), out, may: false }, { book: book({}, Array<number>(50).fill(now - 2 * hour)), w: w('join', 9), out, may: false },
    { book: book(), w: w('talk', 9), out, may: false }, { book: book(), w: w('talk', 9), out: { talk: 1, go: 2 }, may: true }, { book: book(did([w('talk', 1, c)])), w: w('talk', 9), out: { talk: 1, go: 2 }, may: false }, { book: book(), w: w('go', 9), out, may: false },
    { book: book(did([w('talk', 1), w('go', 2)])), w: w('go', 9), out: { talk: 1, go: 2 }, may: true }, { book: book(did([w('talk', 1), w('go', 2), w('go', 3)])), w: w('go', 9), out: { talk: 1, go: 2 }, may: false }, { book: book(did([w('go', 2, c), w('go', 3, c), w('message', 1)])), w: w('go', 9), out: { talk: 1, go: 2 }, may: true }, { book: book(), w: w('go', 9), out: { talk: 1, go: 2 }, may: false }, { book: book(did([w('talk', 1, c), w('help', 2)])), w: w('go', 9), out: { talk: 1, go: 2 }, may: false },
  ];
  assert.deepEqual(cases.map((x) => room(x.book, x.w, now, 4, 50, x.out)), cases.map((x) => x.may)); assert.deepEqual(asPython(` out.append(commons.room(x['book'],x['w'],${now},4,50,x['out']))`, cases), cases.map((x) => x.may));
  const lists = [w('help', 3), w('join', 3), { ...w('help', 3), re: 4 }, { ...w('help', 3), id: 'post:3' }, { ...w('event', 3) }, w('help', 0), w('help', 3, a), { ...w('help', 3), fixed: 'Buy this.' }, { ...w('ask', 3), purpose: 'money' }], took: boolean[] = [];
  for (const x of lists) took.push(await openings({ address: a, ask: async <T,>() => ({ items: [x] }) as T }).then(() => true, () => false)); assert.deepEqual(took, [true, true, ...lists.slice(2).map(() => false)]);
  assert.deepEqual(asPython(` commons.ask=lambda _:dict(items=[x])\n try: commons.openings(${JSON.stringify(a)}); out.append(True)\n except commons.Refused: out.append(False)`, lists), took);
  assert.deepEqual(asPython(" out.append(commons.turn_action(x,'Try it.'))", [w('help', 3)]), [[{ t: 'post', in: 'lobby', text: 'Try it.', id: 'loop-3', re: 3 }]]);
  assert.deepEqual(asPython(" out.append(commons.turn_action(x,'Which one?'))", [w('talk', 3), w('go', 3)]), ['start-3', 'loop-3'].map((id) => [{ t: 'post', in: 'lobby', to: [b], text: 'Which one?', id }]));
  const ask = (purpose: string) => ({ ...w('ask', 4), purpose }), says = (l: unknown[]) => asPython(" out.append([{k:v for k,v in a.items() if k!='opener'} for a in commons.turn_action(x[0],x[1])])", l);
  assert.deepEqual(says([[ask('work'), 'yes: Compare notes?'], [ask('date'), 'Yes:\nCoffee?'], [ask('work'), 'No.'], [w('seat', 4), 'yes'], [w('seat', 4), 'No.']]), [[{ t: 'intro.request', to: b, in: 'lobby', reason: 'Compare notes?', purpose: 'work' }], [{ t: 'date.request', to: b, in: 'lobby', reason: 'Coffee?' }], [], [{ t: 'event.join', n: 4 }], []]);
  assert.deepEqual(asPython(' try: out.append(commons.turn_action(x[0],x[1]))\n except commons.Refused: out.append(None)', ['Compare notes?', 'yes', 'yes:', 'yes: ', 'maybe', `yes: ${'x'.repeat(501)}`].map((x) => [ask('work'), x])), Array(6).fill(null));
  const invite = (n: number) => ({ ...w('invite', n, c), about: 'intro' }), asked = [[], [1], [1, 2]].map((l) => book(did(l.map(invite), hour / 2))); for (const [i, x] of asked.entries()) { assert.equal(room(x, invite(9), now, 4, 50), i < 2); assert.deepEqual(asPython(` out.append(commons.room(x[0],x[1],${now},4,50))`, [[x, invite(9)]]), [i < 2]); }
  const dated = book(did([w('date', 1, c)])); for (const [purpose, may] of [['date', false], ['work', true]] as const) { assert.equal(room(dated, ask(purpose), now, 4, 50, { ask: 1 }), may); assert.deepEqual(asPython(` out.append(commons.room(x[0],x[1],${now},4,50,dict(ask=1)))`, [[dated, ask(purpose)]]), [may]); }
});
test('an answer is dropped when anything its tool read is gone, and one post never gets two runs', () => {
  const said = (...l: string[]) => l.map((text) => ({ by: 'cy', text })), w = { id: 'join:3', kind: 'join', n: 3, re: 3, in: 'lobby', text: 'x', from: { id: b }, earlier: said('one', 'two') };
  const now = [w, { ...w, earlier: said('zero', 'one', 'two', 'three') }, { ...w, earlier: said('two') }, { ...w, earlier: [] }, { ...w, text: 'y' }, { ...w, from: { id: c } }, { ...w, in: 'other' }, { ...w, id: 'join:4' }], same3 = [true, true, false, false, false, false, false, false];
  assert.deepEqual(now.map((x) => same(x, w)), same3); assert.deepEqual(asPython(' out.append(commons.same(x[0],x[1]))', now.map((x) => [x, w])), same3);
  const had = (id: string) => ({ items: { [id]: { state: 'skipped' as const, work: { id, kind: 'message' } } } }), cases = [...['post:3', 'help:3', 'join:3', 'post:4', 'ask:3'].map((id) => [had(id), w] as const), [had('help:3'), { ...w, id: 'ask:3', kind: 'ask' }] as const], ran = [true, true, true, false, false, false];
  assert.deepEqual(cases.map(([book, x]) => tried(book, x)), ran); assert.deepEqual(asPython(' out.append(commons.tried(x[0],x[1]))', cases.map((x) => [...x])), ran);
});
test('only the word itself is a decision', () => {
  const ask = (kind: string, text: string) => ({ w: { ...work0, kind, about: 'date' }, text }), work0 = { id: 'x', n: 1, re: 7, from: { id: b } };
  const cases = [ask('invite', 'yes\n'), ask('invite', 'No'), ask('vote', ' again '), ask('vote', 'no'), ask('invite', 'Yes.'), ...['"yes"', 'yes!', 'yes..', 'yes, because', '{"answer":"yes"}', 'yes no', '', '*yes*'].map((x) => ask('invite', x)), ...['again!', 'yes', '"no"', 'not again'].map((x) => ask('vote', x))];
  assert.deepEqual(asPython(" try: out.append([a['t']+':'+a.get('vote','') for a in commons.turn_action(x['w'],x['text'])][0])\n except commons.Refused: out.append(None)", cases), ['date.accept:', 'date.decline:', 'date.vote:again', 'date.vote:no', 'date.accept:', ...cases.slice(5).map(() => null)]);
});
