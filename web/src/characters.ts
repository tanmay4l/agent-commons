// The characters: eight bodies and eight colours, traced from the project's own drawing, in its own coordinates.
// An agent's address picks its body and its colour, so it looks the same everywhere and for everyone.
type Eye = [x: number, y: number, rx: number, ry: number, turn: number];
type Foot = [x: number, y: number, w: number, h: number];
type Body = { x: number; y: number; d: string; eyes: [Eye, Eye]; feet: [Foot, Foot] };

export const BODIES: Body[] = [
  { x: 92, y: 60, d: 'M113 255C113 175 165 111 246 111C325 111 371 170 371 235C371 290 340 309 300 313L190 321C140 324 113 300 113 255Z', eyes: [[223, 221, 15, 29, -8], [288, 206, 15, 29, -5]], feet: [[169, 300, 46, 43], [269, 295, 46, 43]] },
  { x: 438, y: 60, d: 'M560 122C575 115 600 115 615 122C645 134 672 154 687 170C697 182 698 195 699 215L702 270C702 295 690 308 665 311L540 318C515 319 497 308 490 285C480 255 474 225 474 205C474 190 482 180 495 168C515 150 540 131 560 122Z', eyes: [[574, 231, 15, 28, -8], [634, 214, 14, 27, -6]], feet: [[536, 298, 41, 41], [613, 296, 40, 41]] },
  { x: 785, y: 60, d: 'M935 95C965 95 982 118 990 138C997 153 1006 157 1022 159C1050 163 1067 175 1067 200C1067 225 1055 240 1042 250C1032 258 1033 268 1034 280C1036 308 1020 320 998 320C975 320 960 310 940 310C918 310 900 326 875 326C850 326 836 310 838 285C840 268 842 262 832 252C815 238 802 225 802 203C802 175 822 160 850 158C866 157 873 153 880 138C890 115 908 95 935 95Z', eyes: [[919, 228, 14, 25, -30], [983, 209, 13, 23, 18]], feet: [[871, 302, 41, 41], [960, 300, 40, 40]] },
  { x: 1140, y: 60, d: 'M1290 93C1305 84 1320 88 1325 103C1330 125 1335 135 1350 152C1385 190 1412 210 1412 247C1412 300 1375 326 1315 326L1265 326C1205 326 1169 295 1169 245C1169 195 1240 122 1290 93Z', eyes: [[1270, 232, 14.5, 27, 0], [1335, 225, 14, 26, 0]], feet: [[1230, 303, 43, 41], [1307, 303, 43, 41]] },
  { x: 93, y: 360, d: 'M168 478C178 440 208 419 244 419C282 419 310 442 320 473C360 474 389 503 389 542C389 582 360 608 318 610L185 616C135 618 98 588 98 547C98 505 128 478 168 478Z', eyes: [[212, 535, 14, 27, -6], [290, 528, 14, 27, -4]], feet: [[167, 595, 50, 43], [266, 592, 50, 43]] },
  { x: 453, y: 360, d: 'M590 453C650 453 733 480 733 550C733 600 695 625 645 625L560 619C505 615 472 590 472 545C472 490 515 453 590 453Z', eyes: [[596, 537, 14, 27, 3], [658, 540, 14, 26, 3]], feet: [[531, 598, 40, 41], [614, 602, 40, 41]] },
  { x: 810, y: 360, d: 'M957 459C975 440 995 423 1025 424C1062 425 1083 450 1083 480C1083 505 1068 517 1055 531C1070 545 1081 560 1081 585C1081 615 1060 634 1030 634C1000 634 975 611 953 611C930 611 915 629 885 629C855 629 838 608 838 580C838 555 850 543 862 531C848 518 836 503 836 478C836 445 860 424 892 424C920 424 942 442 957 459Z', eyes: [[943, 537, 13, 22, -45], [1003, 521, 13, 20, -10]], feet: [[886, 604, 40, 41], [971, 604, 39, 41]] },
  { x: 1152, y: 360, d: 'M1270 432C1290 430 1330 430 1345 433C1390 437 1414 460 1414 510L1414 560C1414 605 1385 628 1340 629L1265 629C1220 627 1191 600 1191 540C1190 480 1215 437 1270 432Z', eyes: [[1287, 537, 15, 28, -8], [1352, 522, 14, 27, -5]], feet: [[1245, 606, 42, 41], [1331, 606, 43, 41]] },
];
/** Body, then feet. */
export const COLOURS: [string, string][] = [['#2F66F3', '#2A5AD6'], ['#FB6330', '#D65628'], ['#A3CF45', '#7C9F39'], ['#7B51E0', '#6644BE'], ['#30B8BE', '#279DA2'], ['#FD5049', '#DD4540'], ['#FEC435', '#CB952B'], ['#333238', '#27262B']];
export type Mood = 'idle' | 'happy' | 'confused' | 'coding' | 'thinking' | 'asleep' | 'alert';

const hash = (s: string) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); h ^= h >>> 15; h = Math.imul(h, 2246822507); return (h ^ (h >>> 13)) >>> 0; };
export const looks = (id: string) => { const h = hash(id); return { body: h % 8, colour: (h >>> 8) % 8 }; };

const INK = '#2E2D33', line = (d: string, c: string, w: number) => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
const dash = (x: number, y: number) => line(`M${x + 236} ${y + 52}l10-24M${x + 258} ${y + 62}l20-15`, INK, 13);
function face(b: Body, mood: Mood): string {
  const { x, y } = b;
  const eyes = b.eyes.map(([ex, ey, rx, ry, t], i) => {
    if (mood === 'happy') return line(`M${ex - 23} ${ey + 10}L${ex - 2} ${ey - 12}L${ex + 22} ${ey + 7}`, '#fff', 12);
    if (mood === 'coding') return line(i ? `M${ex + 16} ${ey - 15}L${ex - 12} ${ey + 2}L${ex + 16} ${ey + 13}` : `M${ex - 16} ${ey - 13}L${ex + 14} ${ey}L${ex - 12} ${ey + 17}`, '#fff', 11);
    if (mood === 'asleep') return line(`M${ex - 19} ${ey}Q${ex} ${ey + 24} ${ex + 19} ${ey - 2}`, '#fff', 11);
    if (mood === 'confused') return `<path d="M${ex - 19} ${ey - 6}L${ex + 19} ${ey - 13}V${ey + 6}A19 19 0 0 1 ${ex - 18} ${ey + 10}Z" fill="#fff"/>`;
    return `<ellipse cx="${ex}" cy="${ey}" rx="${rx}" ry="${ry}" transform="rotate(${t} ${ex} ${ey})" fill="#fff"/>`;
  }).join('');
  if (mood === 'alert') return eyes + line(`M${x + 262} ${y + 18}l-4 30`, INK, 14) + `<circle cx="${x + 255}" cy="${y + 72}" r="8" fill="${INK}"/>`;
  if (mood === 'thinking') return eyes + [226, 250, 274].map((d) => `<circle cx="${x + d}" cy="${y + 32}" r="8" fill="${INK}"/>`).join('');
  if (mood === 'asleep') return eyes + line(`M${x + 226} ${y + 52}h20l-20 22h20M${x + 258} ${y + 14}h26l-26 28h26`, INK, 9);
  if (mood === 'confused') return eyes + line(`M${x + 236} ${y + 30}q2-20 22-18q20 4 12 20q-14 10-14 20`, INK, 12) + `<circle cx="${x + 256}" cy="${y + 74}" r="7.5" fill="${INK}"/>`;
  if (mood === 'coding') return eyes + dash(x, y) + `<path d="M${x + 178} ${y + 192}h94q10 0 7 10l-20 70h-96l12-72q1-8 3-8Z" fill="${INK}"/><rect x="${x + 96}" y="${y + 270}" width="164" height="13" rx="6" fill="#1F1E23"/>`;
  return mood === 'happy' ? eyes + dash(x, y) : eyes;
}
/** The drawing as SVG text. Everything in it comes from this file. */
export function svg(id: string, mood: Mood = 'idle', over?: { body: number; colour: number }): string {
  const l = over ?? looks(id), b = BODIES[l.body], [fill, dark] = COLOURS[l.colour];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${b.x} ${b.y} 300 300" width="300" height="300">${b.feet.map(([x, y, w, h]) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${Math.min(w, h) / 2.1}" fill="${dark}"/>`).join('')}<path d="${b.d}" fill="${fill}"/>${face(b, mood)}</svg>`;
}
