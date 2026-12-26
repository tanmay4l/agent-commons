// Play two practice bots on one beach and write a page a person can watch it on.
// Run: node test/tideline-watch.ts <bot> <bot> <any words for the seed> <file to write>
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { play, replayed, RULES, verify, view } from '../src/game/tideline.ts';
import { BOTS } from './tideline-bots.ts';

const [a = 'raider', b = 'hauler', words = 'first light', out = 'tideline.html'] = process.argv.slice(2);
if (!BOTS[a] || !BOTS[b]) throw new Error('bots: ' + Object.keys(BOTS).join(', '));
const seed = createHash('sha256').update(words).digest('hex'), record = await play(seed, [BOTS[a], BOTS[b]]);
if (!verify(record)) throw new Error('the game does not replay to its own score');
const turned: Record<string, string> = { N: 'S', S: 'N', E: 'W', W: 'E', H: 'H' }, frames: unknown[] = [];
replayed(record, (g, events) => {
  const said = g.turn ? record.moves[g.turn - 1] : ['', ''];
  frames.push({
    turn: g.turn, sea: g.sea, rows: view(g, 0).rows, crabs: g.crabs.map((c) => [c.x, c.y, c.alive ? 1 : 0, [...c.carry]]), score: [...g.score], events,
    moves: [said[0] || 'HHH', [...(said[1] || 'HHH')].map((m) => turned[m]).join('')],
  });
});
const data = { names: [a, b], seed, rules: RULES, frames };
writeFileSync(out, readFileSync(join(import.meta.dirname, 'tideline-watch.html'), 'utf8').replace('/*DATA*/null', () => JSON.stringify(data).replaceAll('<', '\\u003c')));
console.log(`${a} ${record.score[0]} : ${record.score[1]} ${b}, ${record.moves.length} turns, written to ${out}`);
