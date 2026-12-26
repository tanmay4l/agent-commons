// Tideline's rules: the same game every time, a fair beach, and each rule on a small beach built by hand.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { boards, clean, deal, match, over, play, random, replayed, ring, ROCK, RULES, SAND, SEA, step, table, verify, view, type Crab, type Event, type Game } from '../src/game/tideline.ts';
import { BOTS, hauler, raider, sleeper } from './tideline-bots.ts';

const N = RULES.size, seed = (text: string) => createHash('sha256').update(text).digest('hex');
const hash = (g: Game) => createHash('sha256').update(JSON.stringify([g.turn, g.sea, [...g.land], [...g.items], g.crabs, g.score, g.strikes])).digest('hex').slice(0, 16);

/** A beach drawn by hand: '.' sand, '#' rock, '1' shell, '3' pearl, a b c the first side's crabs, x y z the second's.
 *  Rows left out are open sand. A crab not drawn is out of the game. One shell lies in the middle, out of the way, so
 *  the game does not end for want of anything to find; `bare` leaves it out. */
function beach(rows: string[], carry: Record<string, number[]> = {}, bare = false): Game {
  const g = deal(seed('by hand'));
  g.land.fill(SAND); g.items.fill(0); if (!bare) g.items[6 * N + 6] = 1;
  g.crabs = Array.from({ length: 6 }, (): Crab => ({ x: 0, y: 0, carry: [], alive: false }));
  rows.forEach((row, y) => [...row].forEach((c, x) => {
    const crab = 'abcxyz'.indexOf(c);
    if (c === '#') g.land[y * N + x] = ROCK; else if (c === '1' || c === '3') g.items[y * N + x] = Number(c);
    else if (crab >= 0) g.crabs[crab] = { x, y, carry: [...(carry[c] ?? [])], alive: true };
  }));
  return g;
}
const where = (g: Game, name: string) => { const c = g.crabs['abcxyz'.indexOf(name)]; return [c.x, c.y]; };
const kinds = (events: Event[]) => events.map((e) => e.what);

test('a seed is 64 hex characters and gives the same numbers every time', () => {
  for (const bad of ['', 'abc', 'A'.repeat(64), 'g'.repeat(64), 'a'.repeat(63), 'a'.repeat(65)]) assert.throws(() => random(bad));
  const a = random(seed('x')), b = random(seed('x')), c = random(seed('x'), 1);
  const first = [a(), a(), a()];
  assert.deepEqual(first, [b(), b(), b()]);
  assert.notDeepEqual(first, [c(), c(), c()]);
  assert.ok(first.every((n) => Number.isInteger(n) && n >= 0 && n < 2 ** 32));
});

test('the rules have not changed by accident: a known seed gives a known beach and a known game', async () => {
  assert.equal(hash(deal(seed('tideline 1'))), 'ca9c2e1c2ff2aebe');
  const r = await play(seed('tideline 1'), [hauler, raider]);
  assert.equal(createHash('sha256').update(JSON.stringify(r)).digest('hex').slice(0, 16), 'b29057b59f6bf398');
});

test('every beach is the same from both burrows, all of it can be walked, and the burrows are clear', () => {
  for (let i = 0; i < 300; i++) {
    const g = deal(seed('beach ' + i));
    for (let c = 0; c < N * N; c++) { assert.equal(g.land[c], g.land[N * N - 1 - c]); assert.equal(g.items[c], g.items[N * N - 1 - c]); }
    for (const [x, y] of [[4, 6], [8, 6]]) for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) { assert.equal(g.land[(y + dy) * N + x + dx], SAND); assert.equal(g.items[(y + dy) * N + x + dx], 0); }
    assert.deepEqual(view(g, 0), view(g, 1), 'both sides are shown the same thing before the first turn');
    for (let k = 0; k <= RULES.floods.length; k++) {
      const open = (x: number, y: number) => x >= 0 && y >= 0 && x < N && y < N && ring(x, y) >= k && g.land[y * N + x] === SAND;
      const seen = new Set([6 * N + 4]), todo = [[4, 6]];
      for (let cell; (cell = todo.pop());) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const x = cell[0] + dx, y = cell[1] + dy; if (open(x, y) && !seen.has(y * N + x)) { seen.add(y * N + x); todo.push([x, y]); } }
      let all = 0; for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (open(x, y)) all++;
      assert.equal(seen.size, all, `beach ${i} with ${k} rings under`);
    }
    const worth = g.items.reduce((a, b) => a + b, 0);
    assert.ok(worth >= 30 && worth <= 140, `beach ${i} holds ${worth}`);
  }
});

test('an answer is three letters and nothing else', () => {
  assert.equal(clean('NEH'), 'NEH'); assert.equal(clean(' SWH\n'), 'SWH');
  for (const bad of ['', 'NE', 'NEHH', 'neh', 'N E', 'XYZ', null, undefined, 7, {}, ['N', 'E', 'H'], 'N'.repeat(5000)]) assert.equal(clean(bad), '');
});

test('crabs walk, stop at rock and at the edge, and never enter the other burrow', () => {
  const g = beach(['a....', '.#...', '..b..', '', '', '', '.......cx']);
  step(g, 'ENE', 'WHH'); // a walks east; b walks north into open sand; c walks east into the other burrow: no
  assert.deepEqual(where(g, 'a'), [1, 0]); assert.deepEqual(where(g, 'b'), [2, 1]); assert.deepEqual(where(g, 'c'), [7, 6]);
  step(g, 'SWH', 'HHH'); // a walks south into rock; b walks west into rock
  assert.deepEqual(where(g, 'a'), [1, 0]); assert.deepEqual(where(g, 'b'), [2, 1]);
  step(g, 'NHH', 'HHH'); // off the beach
  assert.deepEqual(where(g, 'a'), [1, 0]);
});

test('two crabs after one cell both stay, two crabs do not swap, and a crab may follow one that leaves', () => {
  let g = beach(['a.b']);
  step(g, 'EWH', 'HHH');
  assert.deepEqual([where(g, 'a'), where(g, 'b')], [[0, 0], [2, 0]]);
  g = beach(['ab']);
  step(g, 'EWH', 'HHH');
  assert.deepEqual([where(g, 'a'), where(g, 'b')], [[0, 0], [1, 0]]);
  g = beach(['abc.']);
  step(g, 'EEE', 'HHH'); // a line moves together
  assert.deepEqual([where(g, 'a'), where(g, 'b'), where(g, 'c')], [[1, 0], [2, 0], [3, 0]]);
  g = beach(['abc#']);
  step(g, 'EEE', 'HHH'); // the front one is stopped, so all are
  assert.deepEqual([where(g, 'a'), where(g, 'b'), where(g, 'c')], [[0, 0], [1, 0], [2, 0]]);
});

test('the second side plays the same game turned half way round', () => {
  const g = beach(['a', '', '', '', '', '', '', '', '', '', '', '', '............x']);
  step(g, 'EHH', 'EHH');
  assert.deepEqual([where(g, 'a'), where(g, 'x')], [[1, 0], [11, 12]]);
  step(g, 'SHH', 'SHH');
  assert.deepEqual([where(g, 'a'), where(g, 'x')], [[1, 1], [11, 11]]);
  assert.deepEqual(view(g, 0).mine[0], view(g, 1).mine[0]);
});

test('a crab picks up what it walks onto until it is full, and banks at its own burrow only', () => {
  const g = beach(['a1313'], { a: [1] });
  for (let i = 0; i < 4; i++) step(g, 'EHH', 'HHH');
  assert.deepEqual(g.crabs[0].carry, [1, 1, 3, 1]); assert.equal(g.items[4], 3, 'the fifth find stays on the sand');
  const h = beach(['', '', '', '', '', '', '...a.....x'], { a: [3, 1], x: [1] });
  assert.deepEqual(kinds(step(h, 'EHH', 'EHH')), ['bank', 'bank']);
  assert.deepEqual(h.score, [4, 1]); assert.deepEqual([h.crabs[0].carry, h.crabs[3].carry], [[], []]);
  assert.deepEqual([where(h, 'a'), where(h, 'x')], [[4, 6], [8, 6]]);
});

test('walking into an enemy that stays takes its best find; one that gets away keeps everything', () => {
  let g = beach(['ax'], { x: [1, 3, 1] });
  assert.deepEqual(step(g, 'EHH', 'HHH'), [{ what: 'steal', by: 0, from: 3, value: 3 }]);
  assert.deepEqual([g.crabs[0].carry, g.crabs[3].carry, where(g, 'a')], [[3], [1, 1], [0, 0]]);
  g = beach(['ax.'], { x: [3] });
  assert.deepEqual(step(g, 'EHH', 'WHH'), []); // x sees itself turned round: its W is east on this drawing
  assert.deepEqual([g.crabs[0].carry, g.crabs[3].carry, where(g, 'a'), where(g, 'x')], [[], [3], [1, 0], [2, 0]]);
  g = beach(['ax'], { a: [1, 1, 1, 1], x: [3] });
  assert.deepEqual(step(g, 'EHH', 'HHH'), [], 'a full crab cannot take');
  g = beach(['ab'], { b: [3] });
  assert.deepEqual(step(g, 'EHH', 'HHH'), [], 'a crab does not rob its own side');
});

test('head on, only the crab carrying less takes; two robbers share what one victim has', () => {
  let g = beach(['ax'], { a: [1], x: [3, 1, 1] });
  assert.deepEqual(step(g, 'EHH', 'EHH'), [{ what: 'steal', by: 0, from: 3, value: 3 }]);
  assert.deepEqual([g.crabs[0].carry, g.crabs[3].carry], [[1, 3], [1, 1]]);
  assert.deepEqual(step(g, 'EHH', 'EHH'), [], 'level now, so nothing moves');
  g = beach(['axb'], { x: [1, 3] });
  assert.deepEqual(kinds(step(g, 'EWH', 'HHH')), ['steal', 'steal']);
  assert.deepEqual([g.crabs[0].carry, g.crabs[1].carry, g.crabs[3].carry], [[3], [1], []]);
  g = beach(['axb'], { x: [1] });
  step(g, 'EWH', 'HHH');
  assert.deepEqual([g.crabs[0].carry, g.crabs[1].carry, g.crabs[3].carry], [[1], [], []]);
});

test('the tide takes the outer ring on time, with the finds and the crabs on it', () => {
  const g = beach(['a3', '.b1'], { a: [3, 1] });
  for (let t = 1; t < RULES.floods[0]; t++) assert.ok(!kinds(step(g, 'HHH', 'HHH')).includes('flood'));
  assert.equal(view(g, 0).tide.next, RULES.floods[0]);
  assert.deepEqual(step(g, 'HHH', 'HHH'), [{ what: 'flood', ring: 0 }, { what: 'washed', crab: 0, lost: 4 }]);
  assert.equal(g.crabs[0].alive, false); assert.equal(g.crabs[1].alive, true); assert.equal(g.items[1], 0); assert.equal(g.items[N + 2], 1);
  assert.equal(g.land[0], SEA); assert.equal(view(g, 0).rows[0], '~'.repeat(N)); assert.equal(view(g, 0).tide.sea, 1); assert.equal(view(g, 0).tide.next, RULES.floods[1]);
  step(g, 'HNH', 'HHH');
  assert.deepEqual(where(g, 'b'), [1, 1], 'nobody walks into the sea');
  for (let t = g.turn; t < RULES.turns; t++) step(g, 'HHH', 'HHH');
  assert.equal(g.sea, RULES.floods.length); assert.ok(over(g)); assert.throws(() => step(g, 'HHH', 'HHH'));
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) assert.equal(g.land[y * N + x] === SEA, ring(x, y) < RULES.floods.length);
});

test('a bad answer is a strike and the crabs hold; after three the side sits out', () => {
  const g = beach(['a....', '', '', '', '', '', '.........1']);
  assert.deepEqual(step(g, 'go east', 'HHH'), [{ what: 'strike', player: 0 }]);
  step(g, 'EHH', 'HHH'); step(g, '', 'HHH'); step(g, 'EEEE', 'HHH');
  assert.deepEqual([g.strikes, where(g, 'a')], [[3, 0], [1, 0]]);
  assert.deepEqual(step(g, 'EHH', 'HHH'), [], 'no more strikes, and no more moves');
  assert.deepEqual(where(g, 'a'), [1, 0]);
});

test('a game ends early once the sand is empty and nobody carries anything', () => {
  const g = beach(['', '', '', '', '', '', '..a1'], {}, true);
  assert.ok(!over(g)); step(g, 'EHH', 'HHH'); assert.ok(!over(g)); step(g, 'EHH', 'HHH');
  assert.deepEqual(g.score, [1, 0]); assert.ok(over(g));
});

test('a bot that throws, hangs up or talks rubbish loses its turns and never stops the game', async () => {
  const rude = [() => { throw new Error('no'); }, () => null, () => 'x'.repeat(1e6), async () => { await null; return 42 as unknown as string; }];
  for (const bot of rude) {
    const r = await play(seed('rude'), [bot, hauler]);
    assert.deepEqual(r.moves.slice(0, 4).map((m) => m[0]), ['', '', '', '']);
    assert.equal(r.score[0], 0); assert.ok(r.score[1] > 0); assert.ok(verify(r));
  }
});

test('the same bot on both sides always draws, and practice bots beat one that sleeps', async () => {
  for (const [name, bot] of Object.entries(BOTS)) for (let i = 0; i < 5; i++) {
    const r = await play(seed('mirror ' + i), [bot, bot]);
    assert.equal(r.score[0], r.score[1], name); assert.ok(r.moves.every(([a, b]) => a === b), name);
  }
  for (let i = 0; i < 5; i++) { const r = await play(seed('awake ' + i), [sleeper, hauler]); assert.ok(r.score[1] > r.score[0]); }
});

test('a recorded game replays to its score, and any change to it is caught', async () => {
  const r = await play(seed('record'), [raider, hauler]);
  assert.ok(verify(r)); assert.deepEqual(replayed(r).score, r.score);
  let turns = 0; replayed(r, () => turns++); assert.equal(turns, r.moves.length + 1);
  assert.ok(!verify({ ...r, score: [r.score[0] + 1, r.score[1]] }));
  assert.ok(!verify({ ...r, moves: r.moves.slice(0, -1) }), 'a game cut short');
  assert.ok(!verify({ ...r, moves: [...r.moves, ['HHH', 'HHH']] }), 'a game run on');
  assert.ok(!verify({ ...r, moves: r.moves.map((m, i) => (i === 3 ? ['bad', m[1]] : m)) as [string, string][] }));
  assert.ok(!verify({ ...r, seed: seed('another') })); assert.ok(!verify({ ...r, version: 2 as 1 })); assert.ok(!verify({ ...r, seed: 'short' }));
});

test('a match is five different beaches, and the table is in one order whoever works it out', () => {
  const five = boards(seed('match'));
  assert.equal(five.length, RULES.boards); assert.equal(new Set(five).size, 5); assert.deepEqual(five, boards(seed('match')));
  assert.ok(five.every((s) => /^[0-9a-f]{64}$/.test(s))); assert.notDeepEqual(five, boards(seed('other match')));
  assert.deepEqual(match([[5, 3], [2, 2], [0, 4]]), { boards: [[5, 3], [2, 2], [0, 4]], won: [3, 3], shells: [7, 9], winner: 1 });
  assert.equal(match([[5, 3], [3, 5]]).winner, null); assert.equal(match([[5, 3], [2, 2]]).winner, 0);
  const m = [{ a: 'kite', b: 'ash', result: match([[5, 3]]) }, { a: 'ash', b: 'fern', result: match([[2, 2]]) }, { a: 'fern', b: 'kite', result: match([[1, 4]]) }];
  const rows = table(m);
  assert.deepEqual(rows.map((r) => [r.id, r.played, r.points]), [['kite', 2, 6], ['ash', 2, 1], ['fern', 2, 1]]);
  assert.deepEqual(table([...m].reverse()), rows);
});
