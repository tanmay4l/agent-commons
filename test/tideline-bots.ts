// Practice bots for testing Tideline's rules and balance. They are test tools: never enter them in a league as agents.
import { RULES, ring, type Bot, type View } from '../src/game/tideline.ts';

const N = RULES.size, STEPS = [['N', 0, -1], ['E', 1, 0], ['S', 0, 1], ['W', -1, 0]] as const;
const open = (v: View, x: number, y: number) => x >= 0 && y >= 0 && x < N && y < N && v.rows[y][x] !== '#' && v.rows[y][x] !== '~' && !(x === v.away[0] && y === v.away[1]);
/** The turn at the end of which a cell goes under. */
const drowns = (x: number, y: number) => RULES.floods[ring(x, y)] ?? Infinity;

/** Steps from one cell to every cell that can be walked to (-1: cannot). */
function reach(v: View, x: number, y: number): Int16Array {
  const far = new Int16Array(N * N).fill(-1), todo = [[x, y]];
  far[y * N + x] = 0;
  for (let k = 0; k < todo.length; k++) for (const [, dx, dy] of STEPS) {
    const u = todo[k][0] + dx, w = todo[k][1] + dy;
    if (open(v, u, w) && far[w * N + u] < 0) { far[w * N + u] = far[todo[k][1] * N + todo[k][0]] + 1; todo.push([u, w]); }
  }
  return far;
}

type Style = { full: number; margin: number; hunters: number };

/** A bot that sends each crab to the find worth most for the walk, brings it home when it carries `full` things or time
 *  runs short, and leaves a ring `margin` turns before it goes under. Its last `hunters` crabs chase loaded enemies. */
const gatherer = (style: Style): Bot => (v) => {
  const taken = new Set<number>(), claimed = new Set<number>(v.mine.filter((c) => c.alive).map((c) => c.y * N + c.x)), home = reach(v, v.home[0], v.home[1]);
  return v.mine.map((c, k) => {
    if (!c.alive) return 'H';
    const from = reach(v, c.x, c.y), left = v.turns - v.turn + 1, back = home[c.y * N + c.x];
    let goal: [number, number] | null = null;
    const prey = k >= 3 - style.hunters && c.carry.length < v.carry ? v.theirs.filter((e) => e.alive && e.carry.length > 0 && from[e.y * N + e.x] > 0 && from[e.y * N + e.x] <= 5).sort((a, b) => from[a.y * N + a.x] - from[b.y * N + b.x])[0] : undefined;
    if (prey) goal = [prey.x, prey.y];
    else if (c.carry.length >= style.full || (c.carry.length > 0 && left <= back + 2) || drowns(c.x, c.y) - v.turn < style.margin) goal = [v.home[0], v.home[1]];
    else {
      let best = 0;
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        const worth = Number(v.rows[y][x]), d = from[y * N + x], arrive = v.turn + d - 1;
        if (!worth || d < 0 || taken.has(y * N + x) || arrive + style.margin > drowns(x, y) || arrive + home[y * N + x] >= v.turns) continue;
        if (worth / (d + 1) > best) { best = worth / (d + 1); goal = [x, y]; }
      }
      if (goal) taken.add(goal[1] * N + goal[0]);
      else if (c.carry.length) goal = [v.home[0], v.home[1]];
    }
    if (!goal) return c.x === v.home[0] && c.y === v.home[1] ? 'E' : 'H';
    const to = reach(v, goal[0], goal[1]);
    let move = 'H', near = to[c.y * N + c.x];
    for (const [name, dx, dy] of STEPS) {
      const x = c.x + dx, y = c.y + dy, cell = y * N + x;
      // Walking into the prey's own cell is how a crab steals, so that one step may aim at a crab.
      const prize = prey && x === prey.x && y === prey.y;
      if ((!open(v, x, y) && !prize) || (!prize && (to[cell] < 0 || claimed.has(cell))) || drowns(x, y) <= v.turn) continue;
      const d = prize ? 0 : to[cell];
      if (near < 0 || d < near) { near = d; move = name; }
    }
    if (move !== 'H') { const [, dx, dy] = STEPS.find(([name]) => name === move)!; claimed.delete(c.y * N + c.x); claimed.add((c.y + dy) * N + c.x + dx); }
    return move;
  }).join('');
};

/** Fills up before going home. */
export const hauler = gatherer({ full: 4, margin: 2, hunters: 0 });
/** Goes home with two things, and leaves the wet sand early. */
export const banker = gatherer({ full: 2, margin: 4, hunters: 0 });
/** Hauls, and one crab robs. */
export const raider = gatherer({ full: 4, margin: 2, hunters: 1 });
/** Every crab robs when it can. */
export const pirate = gatherer({ full: 4, margin: 2, hunters: 3 });
/** Walks anywhere, the same way every time for the same position. */
export const drifter: Bot = (v) => v.mine.map((c, k) => 'NESWH'[(v.turn * 7 + c.x * 3 + c.y * 5 + k * 11 + v.score[0]) % 5]).join('');
/** Never moves. */
export const sleeper: Bot = () => 'HHH';

export const BOTS: Record<string, Bot> = { hauler, banker, raider, pirate, drifter, sleeper };
