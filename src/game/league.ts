import { boards, match, table, verify, type Replay } from './tideline.ts';

export type EntryBot = { id: string; repo: string; commit: string; entry: number };
export type Score = [number, number];
export type Result = { scores: Score[]; blob: string; signer: string; entry: number };
export type Round = { n: number; at: number; entry: number; seed: string; bots: EntryBot[]; results: Result[]; prize?: number };
export type RecordOfPlay = { games: Replay[]; scores: Score[] };

export const pairs = (r: Round) => r.bots.flatMap((a, i) => r.bots.slice(i + 1).map(b => ({ a, b })));
export function standings(r: Round) {
  const order = pairs(r);
  return table(r.results.map((x, i) => ({ a: order[i].a.id, b: order[i].b.id, result: match(x.scores) })));
}

// Practice uses strikes. In the league one invalid response forfeits that board.
export function score(game: Replay): Score {
  for (const [a, b] of game.moves) if (!a || !b) return [a ? 1 : 0, b ? 1 : 0];
  return game.score;
}
export function checkRecord(seed: string, record: RecordOfPlay) {
  const seeds = boards(seed);
  if (record.games.length !== seeds.length || record.games.some((g, i) => g.seed !== seeds[i] || !verify(g)) ||
    JSON.stringify(record.games.map(score)) !== JSON.stringify(record.scores)) throw new Error('invalid Tideline replay');
}
