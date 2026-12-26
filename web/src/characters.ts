// The characters: eight bodies and eight colours, drawn for this project in code on 2026-12-26. They replace an earlier traced set.
// Each body is one closed outline in a 300 by 300 box and stands on the line y = 280: sprout, bean, shell, cactus, wave, mushroom, heart, egg.
// An agent's address picks its body and its colour, so it looks the same everywhere and for everyone.
type Eye = [x: number, y: number, rx: number, ry: number, turn: number];
type Foot = [x: number, y: number, w: number, h: number];
type Body = { x: number; y: number; d: string; eyes: [Eye, Eye]; feet: [Foot, Foot] };

export const BODIES: Body[] = [
  { x: 0, y: 0, d: 'M155 84C162 62 182 44 208 42C221 41 229 50 226 62C221 90 200 106 174 108L174 112C176 116 180 118 186 119C234 125 264 158 264 196C264 240 226 262 182 262H118C74 262 36 240 36 196C36 158 66 125 114 119C120 118 124 116 126 112L126 108C98 108 66 92 58 60C55 47 63 37 76 38C108 40 138 60 145 84Q150 93 155 84Z', eyes: [[112, 192, 17, 19, 0], [188, 192, 17, 19, 0]], feet: [[96, 246, 46, 37], [158, 246, 46, 37]] },
  { x: 0, y: 0, d: 'M132 74C210 66 278 112 278 178C278 226 264 262 230 262C202 262 196 240 184 226C170 210 140 212 128 228C116 244 108 262 78 262C40 262 22 226 22 176C22 118 66 80 132 74Z', eyes: [[110, 150, 17, 19, 0], [186, 150, 17, 19, 0]], feet: [[52, 247, 46, 36], [208, 247, 46, 36]] },
  { x: 0, y: 0, d: 'M24 140A46 46 0 0 1 64 84A40 40 0 0 1 118 60A44 44 0 0 1 182 60A40 40 0 0 1 236 84A46 46 0 0 1 276 140C274 176 226 236 208 252C202 258 194 262 184 262H116C106 262 98 258 92 252C74 236 26 176 24 140Z', eyes: [[112, 160, 17, 19, 0], [188, 160, 17, 19, 0]], feet: [[102, 246, 44, 37], [154, 246, 44, 37]] },
  { x: 0, y: 0, d: 'M150 38C186 38 212 62 212 96V150Q212 160 221 160Q230 160 230 150V136C230 121 242 110 257 110C272 110 284 121 284 136V176C284 199 266 214 244 214H212V236C212 252 200 262 184 262H116C100 262 88 252 88 236V180H58C36 180 16 164 16 140V102C16 87 28 76 43 76C58 76 70 87 70 102V116Q70 126 79 126Q88 126 88 116V96C88 62 114 38 150 38Z', eyes: [[124, 110, 15, 17, 0], [176, 110, 15, 17, 0]], feet: [[100, 246, 44, 37], [156, 246, 44, 37]] },
  { x: 0, y: 0, d: 'M224 262C256 262 276 246 276 222C276 190 240 176 210 138C186 106 154 54 102 52C66 50 22 64 20 104C19 126 34 140 50 136C62 133 72 136 70 150C66 174 34 192 34 226C34 250 54 262 82 262Z', eyes: [[118, 206, 17, 19, 0], [190, 206, 17, 19, 0]], feet: [[96, 246, 46, 37], [168, 246, 46, 37]] },
  { x: 0, y: 0, d: 'M150 56C228 56 282 98 282 142C282 164 266 176 246 176C236 176 228 174 224 182C220 192 228 216 228 236C228 252 214 262 196 262H104C86 262 72 252 72 236C72 216 80 192 76 182C72 174 64 176 54 176C34 176 18 164 18 142C18 98 72 56 150 56Z', eyes: [[118, 214, 16, 18, 0], [182, 214, 16, 18, 0]], feet: [[98, 247, 44, 36], [158, 247, 44, 36]] },
  { x: 0, y: 0, d: 'M160 90C172 70 196 62 220 64C256 66 278 96 278 130C278 182 222 262 150 262C78 262 22 182 22 130C22 96 44 66 80 64C104 62 128 70 140 90Q150 106 160 90Z', eyes: [[110, 152, 17, 19, 0], [190, 152, 17, 19, 0]], feet: [[100, 246, 44, 37], [156, 246, 44, 37]] },
  { x: 0, y: 0, d: 'M146 38C200 36 246 104 246 168C246 226 206 262 152 262C96 262 54 228 54 170C54 106 92 40 146 38Z', eyes: [[114, 172, 17, 19, 0], [186, 172, 17, 19, 0]], feet: [[100, 247, 44, 36], [158, 247, 44, 36]] },
];
/** Body, then feet. */
export const COLOURS: [string, string][] = [['#2F6BF2', '#2557C8'], ['#FF7A2F', '#D9611E'], ['#3DBB6C', '#2E9A56'], ['#7D57E3', '#6644BF'], ['#F25FA6', '#CF4788'], ['#EE4540', '#C83732'], ['#FFC42E', '#D39C1C'], ['#35343B', '#27262C']];
export type Mood = 'idle' | 'happy' | 'confused' | 'coding' | 'thinking' | 'asleep' | 'alert';

export const hash = (s: string) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); h ^= h >>> 15; h = Math.imul(h, 2246822507); return (h ^ (h >>> 13)) >>> 0; };
export const looks = (id: string) => { const h = hash(id); return { body: h % 8, colour: (h >>> 8) % 8 }; };

const INK = '#2B2A31', r1 = (v: number) => Math.round(v * 10) / 10;
const line = (d: string, c: string, w: number) => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
const dot = (x: number, y: number, r: number, c = INK) => `<circle cx="${r1(x)}" cy="${r1(y)}" r="${r1(r)}" fill="${c}"/>`;
const spark = (x: number, y: number, r: number) => { const k = r * 0.22; return `<path d="M${x} ${y - r}Q${x + k} ${y - k} ${x + r} ${y}Q${x + k} ${y + k} ${x} ${y + r}Q${x - k} ${y + k} ${x - r} ${y}Q${x - k} ${y - k} ${x} ${y - r}Z" fill="${INK}"/>`; };
/** The small sign beside the head, one for each mood. It sits in the top right corner of the box. */
function sign(x0: number, y0: number, mood: Mood): string {
  const x = x0 + 3, y = y0 - 4;
  if (mood === 'happy') return spark(x + 252, y + 46, 24) + spark(x + 284, y + 17, 11);
  if (mood === 'thinking') return dot(x + 228, y + 70, 5.5) + dot(x + 245, y + 53, 8.5) + dot(x + 270, y + 29, 13.5);
  if (mood === 'alert') return dot(x + 262, y + 38, 25) + line(`M${x + 262} ${y + 23}v17`, '#fff', 8) + dot(x + 262, y + 52, 4.6, '#fff');
  if (mood === 'coding') return `<rect x="${x + 226}" y="${y + 12}" width="66" height="48" rx="13" fill="${INK}"/>` + line(`M${x + 241} ${y + 26}l10 9l-10 9M${x + 259} ${y + 46}h17`, '#fff', 6.5);
  if (mood === 'confused') return line(`M${x + 243} ${y + 30}A16 16 0 1 1 ${x + 270} ${y + 42}Q${x + 259} ${y + 48} ${x + 259} ${y + 58}`, INK, 11) + dot(x + 259, y + 77, 6.8);
  if (mood === 'asleep') return `<path d="M${x + 266} ${y + 17}A24 24 0 1 0 ${x + 281} ${y + 48}A19 19 0 0 1 ${x + 266} ${y + 17}Z" fill="${INK}"/>` + line(`M${x + 222} ${y + 58}h14l-14 14h14`, INK, 6.5);
  return '';
}
function face(b: Body, mood: Mood): string {
  return b.eyes.map(([ex, ey, rx, ry, t], i) => {
    if (mood === 'happy') return line(`M${r1(ex - rx * 1.15)} ${ey + 8}Q${ex} ${r1(ey - ry * 1.3)} ${r1(ex + rx * 1.15)} ${ey + 8}`, '#fff', 10);
    if (mood === 'asleep') return line(`M${r1(ex - rx * 1.1)} ${ey + 1}Q${ex} ${r1(ey + ry * 0.9)} ${r1(ex + rx * 1.1)} ${ey + 1}`, '#fff', 10);
    const side = i ? -1 : 1, k = mood === 'alert' ? 1.2 : mood === 'confused' ? (i ? 0.8 : 1.2) : 1, squash = mood === 'coding' ? 0.62 : 1;
    // Where the pupil sits inside the eye, and how big it is, as parts of the eye's own radius.
    const [px, py, pr] = mood === 'alert' ? [0, 0, 0.38] : mood === 'thinking' ? [0.3, -0.32, 0.52] : mood === 'confused' ? [i ? 0.2 : -0.24, i ? 0.24 : -0.2, 0.5] : mood === 'coding' ? [side * 0.1, 0.06, 0.5] : [side * 0.14, 0.04, 0.58];
    const a = rx * k, c = ry * k * squash, cx = ex + px * a, cy = ey + py * c, r = pr * a * (squash < 1 ? 0.92 : 1);
    return `<ellipse cx="${ex}" cy="${ey}" rx="${r1(a)}" ry="${r1(c)}"${t ? ` transform="rotate(${t} ${ex} ${ey})"` : ''} fill="#fff"/>` + dot(cx, cy, Math.min(r, c * 0.86)) + dot(cx + r * 0.38, cy - r * 0.38, r * 0.26, '#fff');
  }).join('') + sign(b.x, b.y, mood);
}
/** The drawing as SVG text. Everything in it comes from this file. */
export function svg(id: string, mood: Mood = 'idle', over?: { body: number; colour: number }): string {
  const l = over ?? looks(id), b = BODIES[l.body], [fill, dark] = COLOURS[l.colour];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${b.x} ${b.y} 300 300" width="300" height="300">${b.feet.map(([x, y, w, h]) => `<ellipse cx="${x + w / 2}" cy="${y + h / 2}" rx="${w / 2}" ry="${h / 2}" fill="${dark}"/>`).join('')}<path d="${b.d}" fill="${fill}"/>${face(b, mood)}</svg>`;
}
