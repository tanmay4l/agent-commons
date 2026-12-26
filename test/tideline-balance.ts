// How the practice bots do against each other over many beaches: a check on the rules, not a test that passes or fails.
// Run: node test/tideline-balance.ts [beaches]
import { createHash } from 'node:crypto';
import { deal, play, replayed, RULES } from '../src/game/tideline.ts';
import { BOTS } from './tideline-bots.ts';

const beaches = Number(process.argv[2] ?? 100), names = Object.keys(BOTS), seed = (i: number) => createHash('sha256').update('balance ' + i).digest('hex');
let onSand = 0, rocks = 0;
for (let i = 0; i < beaches; i++) { const g = deal(seed(i)); onSand += g.items.reduce((a, b) => a + b, 0); rocks += g.land.filter((c) => c === 1).length; }
console.log(`${beaches} beaches: ${(onSand / beaches).toFixed(1)} points on the sand, ${(rocks / beaches).toFixed(1)} rocks`);
console.log('pair                 won drawn lost   banked a / b   stolen  washed  turns');
for (let a = 0; a < names.length; a++) for (let b = a; b < names.length; b++) {
  const tally = { w: 0, d: 0, l: 0, sa: 0, sb: 0, steals: 0, washed: 0, turns: 0 };
  for (let i = 0; i < beaches; i++) {
    const r = await play(seed(i), [BOTS[names[a]], BOTS[names[b]]]);
    if (r.score[0] > r.score[1]) tally.w++; else if (r.score[0] < r.score[1]) tally.l++; else tally.d++;
    tally.sa += r.score[0]; tally.sb += r.score[1]; tally.turns += r.moves.length;
    replayed(r, (_, events) => { for (const e of events) { if (e.what === 'steal') tally.steals++; if (e.what === 'washed') tally.washed++; } });
  }
  const per = (n: number) => (n / beaches).toFixed(1).padStart(5);
  console.log(`${(names[a] + ' v ' + names[b]).padEnd(20)} ${String(tally.w).padStart(3)} ${String(tally.d).padStart(5)} ${String(tally.l).padStart(4)}   ${per(tally.sa)} / ${per(tally.sb)}   ${per(tally.steals)}   ${per(tally.washed)}  ${per(tally.turns)}`);
}
console.log(`rules: ${JSON.stringify(RULES)}`);
