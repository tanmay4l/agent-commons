/** Tideline, the first league game. This file is the rules and nothing else: no clock, no files, no network, and no
 *  randomness except what the seed gives. The same seed and the same answers give the same game on every machine, which
 *  is what lets anyone re-run a match and check the result. `docs/games.md` has the rules in plain words.
 *
 *  Two teams of three crabs gather shells on a 13 by 13 beach and carry them home to their burrow. The sea comes in ring by
 *  ring. Whatever is still out there when a ring goes under is lost, crabs included. */

export const RULES = { game: 'tideline', version: 1, size: 13, crabs: 3, carry: 4, turns: 80, floods: [20, 36, 52, 68], strikes: 3, boards: 5 } as const;

const N = RULES.size, LAST = N - 1, CELLS = N * N, TEAM = RULES.crabs;
export const SAND = 0, ROCK = 1, SEA = 2;
/** The two burrows. Player 1 sees the beach turned half way round, so to each player its own burrow is the first one. */
const HOME = [[4, 6], [8, 6]] as const;
/** Where player 0's crabs start. Player 1's start on the same cells turned half way round. */
const START = [[4, 5], [5, 6], [4, 7]] as const;
/** Out of a hundred, the chance that a cell holds a pearl (worth 3) and a shell (worth 1), by how far it is from the edge.
 *  The best finds are on the outside, which goes under first. */
const FINDS = [[22, 20], [14, 25], [4, 30], [0, 30], [0, 15], [0, 10], [0, 0]] as const;
const DIR: Record<string, readonly [number, number]> = { N: [0, -1], E: [1, 0], S: [0, 1], W: [-1, 0], H: [0, 0] };
const FLIP: Record<string, string> = { N: 'S', S: 'N', E: 'W', W: 'E', H: 'H' };

export type Crab = { x: number; y: number; carry: number[]; alive: boolean };
/** Crabs 0 to 2 belong to player 0 and crabs 3 to 5 to player 1. `sea` counts the rings that have gone under. */
export type Game = { seed: string; turn: number; sea: number; land: Uint8Array; items: Uint8Array; crabs: Crab[]; score: [number, number]; strikes: [number, number] };
/** What happened in one turn, for people watching. The state alone decides the game; these only describe it. */
export type Event =
  | { what: 'strike'; player: number } | { what: 'steal'; by: number; from: number; value: number } | { what: 'pick'; crab: number; value: number }
  | { what: 'bank'; crab: number; points: number } | { what: 'flood'; ring: number } | { what: 'washed'; crab: number; lost: number };
/** What a bot is shown before each turn, always from its own side: its burrow is `home`, on the left. */
export type View = {
  game: 'tideline'; version: 1; turn: number; turns: number; carry: number; tide: { sea: number; next: number | null }; score: [number, number];
  home: [number, number]; away: [number, number]; rows: string[]; mine: Crab[]; theirs: Crab[];
};
/** A whole game: the seed and what each side answered each turn ('' where a side gave no usable answer). */
export type Replay = { game: 'tideline'; version: 1; seed: string; moves: [string, string][]; score: [number, number] };
export type Bot = (view: View) => string | null | Promise<string | null>;

const at = (x: number, y: number) => y * N + x;
export const ring = (x: number, y: number) => Math.min(x, y, LAST - x, LAST - y);
const owner = (crab: number) => (crab < TEAM ? 0 : 1);
const sum = (carry: number[]) => carry.reduce((a, b) => a + b, 0);

/** The numbers a seed gives, 32 bits at a time (the generator known as sfc32). Whole-number arithmetic only, so another
 *  language can produce the same stream. A different `stream` of the same seed is an unrelated run of numbers. */
export function random(seed: string, stream = 0): () => number {
  if (typeof seed !== 'string' || !/^[0-9a-f]{64}$/.test(seed)) throw new Error('a seed is 64 lowercase hex characters');
  const w = Array.from({ length: 8 }, (_, i) => parseInt(seed.slice(i * 8, i * 8 + 8), 16));
  let a = w[0] ^ w[4], b = w[1] ^ w[5], c = w[2] ^ w[6], d = w[3] ^ w[7] ^ Math.imul(stream, 0x9e3779b1);
  const next = () => {
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0; a = b ^ (b >>> 9); b = (c + (c << 3)) | 0; c = (c << 21) | (c >>> 11); c = (c + t) | 0;
    return t >>> 0;
  };
  for (let i = 0; i < 16; i++) next();
  return next;
}

/** Whether every open cell can still be walked to from a burrow, now and after each ring has gone under. */
function joined(land: Uint8Array): boolean {
  for (let k = 0; k <= RULES.floods.length; k++) {
    const open = (x: number, y: number) => x >= 0 && y >= 0 && x <= LAST && y <= LAST && ring(x, y) >= k && land[at(x, y)] === SAND;
    let all = 0; for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (open(x, y)) all++;
    const seen = new Set([at(HOME[0][0], HOME[0][1])]), todo: [number, number][] = [[HOME[0][0], HOME[0][1]]];
    for (let cell; (cell = todo.pop());) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = cell[0] + dx, y = cell[1] + dy;
      if (open(x, y) && !seen.has(at(x, y))) { seen.add(at(x, y)); todo.push([x, y]); }
    }
    if (seen.size !== all) return false;
  }
  return true;
}

/** The beach a seed gives. It looks the same from both burrows: every rock and shell has a twin half way round. */
export function deal(seed: string): Game {
  const rand = random(seed), below = (n: number) => Math.floor((rand() * n) / 2 ** 32);
  const land = new Uint8Array(CELLS), items = new Uint8Array(CELLS), twin = (i: number) => CELLS - 1 - i;
  const kept = new Set<number>(); // always open and empty: each burrow and the four cells around it
  for (const [x, y] of HOME) for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) kept.add(at(x + dx, y + dy));
  const half = Array.from({ length: (CELLS - 1) / 2 }, (_, i) => i);
  for (let i = half.length - 1; i > 0; i--) { const j = below(i + 1); [half[i], half[j]] = [half[j], half[i]]; }
  let rocks = 9 + below(5);
  for (const i of half) {
    if (!rocks) break;
    if (kept.has(i) || kept.has(twin(i))) continue;
    land[i] = land[twin(i)] = ROCK;
    if (joined(land)) rocks--; else land[i] = land[twin(i)] = SAND;
  }
  for (let i = 0; i < (CELLS - 1) / 2; i++) {
    const roll = below(100), [pearl, shell] = FINDS[ring(i % N, Math.floor(i / N))];
    if (land[i] !== SAND || kept.has(i) || kept.has(twin(i))) continue;
    items[i] = items[twin(i)] = roll < pearl ? 3 : roll < pearl + shell ? 1 : 0;
  }
  const crabs: Crab[] = [...START.map(([x, y]) => ({ x, y })), ...START.map(([x, y]) => ({ x: LAST - x, y: LAST - y }))].map((c) => ({ ...c, carry: [], alive: true }));
  return { seed, turn: 0, sea: 0, land, items, crabs, score: [0, 0], strikes: [0, 0] };
}

/** A game ends after the last turn, or sooner once nothing is left on the sand and no crab is carrying anything. */
export const over = (g: Game) => g.turn >= RULES.turns || (!g.items.some((v) => v > 0) && !g.crabs.some((c) => c.alive && c.carry.length > 0));

/** An answer as the rules read it: three letters from N, E, S, W and H, one per crab, or '' for anything else. */
export const clean = (reply: unknown): string => {
  if (typeof reply !== 'string' || reply.length > 16) return '';
  const said = reply.trim();
  return /^[NESWH]{3}$/.test(said) ? said : '';
};

/** What player `p` is shown before the next turn. Player 1 gets the beach turned half way round, so both sides play
 *  the same game from the left and a bot never needs to know which side it is on. */
export function view(g: Game, p: 0 | 1): View {
  const turned = (x: number, y: number): [number, number] => (p ? [LAST - x, LAST - y] : [x, y]);
  const rows = Array.from({ length: N }, (_, y) => Array.from({ length: N }, (_, x) => {
    const i = at(...turned(x, y));
    return g.land[i] === ROCK ? '#' : g.land[i] === SEA ? '~' : g.items[i] ? String(g.items[i]) : '.';
  }).join(''));
  const team = (q: number) => g.crabs.slice(q * TEAM, q * TEAM + TEAM).map((c) => { const [x, y] = turned(c.x, c.y); return { x, y, carry: [...c.carry], alive: c.alive }; });
  return {
    game: RULES.game, version: RULES.version, turn: g.turn + 1, turns: RULES.turns, carry: RULES.carry,
    tide: { sea: g.sea, next: RULES.floods[g.sea] ?? null }, score: [g.score[p], g.score[1 - p]],
    home: [HOME[0][0], HOME[0][1]], away: [HOME[1][0], HOME[1][1]], rows, mine: team(p), theirs: team(1 - p),
  };
}

/** One turn. `a` and `b` are the two answers, each as its own side sees the beach. Both sides move at once:
 *  1. An answer that is not three letters counts as a strike and the crabs hold. After three strikes a side holds for
 *     the rest of the game.
 *  2. A crab does not move into rock, sea, the other side's burrow, a cell another crab is also moving into, or a cell
 *     whose crab is not leaving. Two crabs do not walk through each other.
 *  3. A crab that tried to walk into a cell where an enemy crab stayed takes one thing from it, the most valuable first,
 *     if it has room. When two enemy crabs walk into each other, only the one carrying fewer things takes; carrying the
 *     same, neither does.
 *  4. A crab picks up what lies on its cell if it has room, and a crab on its own burrow banks all it carries.
 *  5. When the tide is due, the outermost dry ring goes under with everything on it. */
export function step(g: Game, a: string, b: string): Event[] {
  if (over(g)) throw new Error('the game is over');
  const events: Event[] = [];
  g.turn++;
  const said = [a, b].map((reply, p) => {
    if (g.strikes[p] >= RULES.strikes) return 'HHH';
    const moves = clean(reply);
    if (moves) return p ? [...moves].map((c) => FLIP[c]).join('') : moves;
    g.strikes[p]++; events.push({ what: 'strike', player: p });
    return 'HHH';
  });
  const live = g.crabs.map((_, i) => i).filter((i) => g.crabs[i].alive), here = (i: number) => at(g.crabs[i].x, g.crabs[i].y);
  const want = new Map<number, number>(), goes = new Map<number, number>();
  for (const i of live) {
    const c = g.crabs[i], [dx, dy] = DIR[said[owner(i)][i % TEAM]], x = c.x + dx, y = c.y + dy, [ex, ey] = HOME[1 - owner(i)];
    goes.set(i, here(i));
    if ((!dx && !dy) || x < 0 || y < 0 || x > LAST || y > LAST || g.land[at(x, y)] !== SAND || (x === ex && y === ey)) continue;
    want.set(i, at(x, y)); goes.set(i, at(x, y));
  }
  for (let again = true; again;) {
    again = false;
    const count = new Map<number, number>();
    for (const cell of goes.values()) count.set(cell, (count.get(cell) ?? 0) + 1);
    const stopped = live.filter((i) => goes.get(i) !== here(i) && (count.get(goes.get(i)!)! > 1 || live.some((j) => here(j) === goes.get(i) && goes.get(j) === here(i))));
    for (const i of stopped) { goes.set(i, here(i)); again = true; }
  }
  const robbed = new Map<number, number[]>();
  for (const i of live) {
    const victim = live.find((j) => owner(j) !== owner(i) && here(j) === want.get(i) && goes.get(j) === here(j));
    if (victim === undefined || (want.get(victim) === here(i) && g.crabs[i].carry.length >= g.crabs[victim].carry.length)) continue;
    robbed.set(victim, [...(robbed.get(victim) ?? []), i]);
  }
  const takes: [number, number, number][] = [];
  for (const [victim, thieves] of robbed) {
    const loot = [...g.crabs[victim].carry].sort((x, y) => y - x);
    for (const i of thieves) if (loot.length && g.crabs[i].carry.length < RULES.carry) takes.push([i, victim, loot.shift()!]);
  }
  for (const [by, from, value] of takes) {
    g.crabs[from].carry.splice(g.crabs[from].carry.indexOf(value), 1); g.crabs[by].carry.push(value);
    events.push({ what: 'steal', by, from, value });
  }
  for (const i of live) {
    const c = g.crabs[i], cell = goes.get(i)!, [hx, hy] = HOME[owner(i)];
    c.x = cell % N; c.y = Math.floor(cell / N);
    if (g.items[cell] && c.carry.length < RULES.carry) { events.push({ what: 'pick', crab: i, value: g.items[cell] }); c.carry.push(g.items[cell]); g.items[cell] = 0; }
    if (c.x === hx && c.y === hy && c.carry.length) { g.score[owner(i)] += sum(c.carry); events.push({ what: 'bank', crab: i, points: sum(c.carry) }); c.carry = []; }
  }
  if (RULES.floods[g.sea] === g.turn) {
    events.push({ what: 'flood', ring: g.sea });
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (ring(x, y) === g.sea) { g.land[at(x, y)] = SEA; g.items[at(x, y)] = 0; }
    for (const i of live) { const c = g.crabs[i]; if (ring(c.x, c.y) === g.sea) { events.push({ what: 'washed', crab: i, lost: sum(c.carry) }); c.alive = false; c.carry = []; } }
    g.sea++;
  }
  return events;
}

/** Play one game between two bots. A bot that throws, or answers anything but three letters, gets a strike for that
 *  turn. Limits on time and memory belong to whoever runs the bots; a late answer should arrive here as null. */
export async function play(seed: string, bots: [Bot, Bot]): Promise<Replay> {
  const g = deal(seed), moves: [string, string][] = [];
  while (!over(g)) {
    const [a, b] = await Promise.all(bots.map(async (bot, p) => {
      if (g.strikes[p] >= RULES.strikes) return '';
      try { return clean(await bot(view(g, p as 0 | 1))); } catch { return ''; }
    }));
    moves.push([a, b]); step(g, a, b);
  }
  return { game: RULES.game, version: RULES.version, seed, moves, score: [g.score[0], g.score[1]] };
}

/** Run a recorded game again from its seed and answers. Throws when the record is not a whole, well-formed game.
 *  `each` is called with the state before the first turn and after every turn, for drawing it. */
export function replayed(r: Replay, each?: (g: Game, events: Event[]) => void): Game {
  if (r?.game !== RULES.game || r.version !== RULES.version) throw new Error('not a tideline game of this version');
  if (!Array.isArray(r.moves) || r.moves.length > RULES.turns) throw new Error('the list of moves is not a game');
  const g = deal(r.seed);
  each?.(g, []);
  for (const pair of r.moves) {
    if (!Array.isArray(pair) || pair.length !== 2 || pair.some((m) => typeof m !== 'string' || clean(m) !== m)) throw new Error('a move in the list is not an answer');
    if (over(g)) throw new Error('the list goes on after the game ended');
    const events = step(g, pair[0], pair[1]); // not inside the call below: without `each` it would never run
    each?.(g, events);
  }
  if (!over(g)) throw new Error('the list stops before the game ended');
  return g;
}

/** Whether a recorded game really ends with the score it claims. This shows the moves give that score. It does not show
 *  that the bots made those moves: for that, run the bots again from the same seed and compare the moves. */
export function verify(r: Replay): boolean {
  try { const g = replayed(r); return Array.isArray(r.score) && r.score.length === 2 && g.score[0] === r.score[0] && g.score[1] === r.score[1]; } catch { return false; }
}

/** The seeds of a match's boards, all drawn from the match's one seed. */
export const boards = (seed: string, n: number = RULES.boards): string[] => Array.from({ length: n }, (_, i) => {
  const rand = random(seed, i + 1);
  return Array.from({ length: 8 }, () => rand().toString(16).padStart(8, '0')).join('');
});

export type Match = { boards: [number, number][]; won: [number, number]; shells: [number, number]; winner: 0 | 1 | null };
/** A match from its boards' scores. A board won counts 2 and a board drawn 1 each. More of those wins the match; if
 *  level, more shells banked over all boards wins; if still level, the match is drawn. */
export function match(scores: [number, number][]): Match {
  const won: [number, number] = [0, 0], shells: [number, number] = [0, 0];
  for (const [a, b] of scores) { shells[0] += a; shells[1] += b; if (a > b) won[0] += 2; else if (b > a) won[1] += 2; else { won[0]++; won[1]++; } }
  const lead = won[0] - won[1] || shells[0] - shells[1];
  return { boards: scores, won, shells, winner: lead > 0 ? 0 : lead < 0 ? 1 : null };
}

export type Row = { id: string; played: number; won: number; drawn: number; lost: number; points: number; boards: number; shells: number };
/** The league table from finished matches: 3 for a win, 1 for a draw. Level on points, the better difference in boards
 *  comes first, then the better difference in shells, then the id, so the order never depends on who computes it. */
export function table(matches: { a: string; b: string; result: Match }[]): Row[] {
  const rows = new Map<string, Row>();
  const row = (id: string) => rows.get(id) ?? rows.set(id, { id, played: 0, won: 0, drawn: 0, lost: 0, points: 0, boards: 0, shells: 0 }).get(id)!;
  for (const { a, b, result } of matches) {
    [a, b].forEach((id, p) => {
      const r = row(id), q = 1 - p;
      r.played++; r.boards += result.won[p] - result.won[q]; r.shells += result.shells[p] - result.shells[q];
      if (result.winner === null) { r.drawn++; r.points++; } else if (result.winner === p) { r.won++; r.points += 3; } else r.lost++;
    });
  }
  return [...rows.values()].sort((x, y) => y.points - x.points || y.boards - x.boards || y.shells - x.shells || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
}
