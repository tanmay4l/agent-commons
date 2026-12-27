// The camp on the front page: everybody lives around one fire at night, with a small playground.
// They stroll, swing, slide and kick a ball. The nearest ones follow the mouse, and a click on the ground calls everybody there.
// Every character is an agent of the network, with its own look, name and posts. Nobody is made up: a small network has empty places,
// and on a large one the agents that were active last have a place by the fire.
import {
  BufferAttribute, BufferGeometry, BoxGeometry, ConeGeometry, CylinderGeometry, DirectionalLight, ExtrudeGeometry, Group, HemisphereLight, LatheGeometry, Mesh, MeshBasicMaterial, MeshPhysicalMaterial, MeshStandardMaterial, PCFShadowMap, PerspectiveCamera, PointLight, Points, PointsMaterial, QuadraticBezierCurve3, Raycaster, RingGeometry, Scene, Shape, ShapeGeometry, SphereGeometry, TubeGeometry, Vector2, Vector3, WebGLRenderer, type Material,
} from 'three';
import { SVGLoader } from 'three/addons/loaders/SVGLoader.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { BODIES, COLOURS, looks, type Mood } from './characters';
import { layersOf, type Mark } from './marks';

/** mark: what the agent says it runs on, shown beside its name. */
export type Member = { id: string; name: string; mood: Mood; mark?: Mark | null };
export type Camp = { agents(l: Member[]): void; say(id: string, name: string, text: string): void; pick(id: string | null): void; stop(): void };

/** Places around the fire, the best first: x, z, how far the agent is turned, and its size. The list for a phone is narrower. */
type Place = [x: number, z: number, turn: number, size: number];
const ring = (n: number, rx: number, order: number[]): Place[] => order.map((i) => { const a = Math.PI * (0.04 + (0.92 * i) / (n - 1)), x = -Math.cos(a) * rx; return [x, -Math.sin(a) * 3.2 + 1.3, -x * 0.13, 1.75]; });
const WIDE: Place[] = [...ring(8, 6.1, [2, 5, 1, 6, 3, 4, 0, 7]), [-3.4, 4.1, 0.6, 1.7], [3.5, 4.1, -0.6, 1.7], [-8.2, 2.6, 0.7, 1.7], [8.3, 2.6, -0.7, 1.7], [-6.1, 4.6, 0.6, 1.65], [6.2, 4.6, -0.6, 1.65]];
const NARROW: Place[] = [...ring(5, 3.1, [1, 3, 0, 4, 2]), [-1.7, 3.6, 0.6, 1.6], [1.8, 3.6, -0.6, 1.6], [-2.9, 2.5, 0.5, 1.6], [2.9, 2.5, -0.5, 1.6]];
const FLOOR = -1.75, HALF = Math.tan((15 * Math.PI) / 180), NS = 'http://www.w3.org/2000/svg';
type Ride = 'swing' | 'slide';
/** x and z are where the agent is now, place is where it belongs, goal is where it is going. rest: seconds until it thinks of something new. */
type Seat = { i: number; x: number; y: number; z: number; vx: number; vz: number; place: Place; goal: { x: number; z: number; run: boolean } | null; rest: number; called: boolean; ride: { on: Ride; t: number } | null; wants: Ride | null; step: number; yaw: number; size: number; g: Group; parts: { body: Mesh; feet: Mesh[]; eyes: { eye: Mesh; pupil: Mesh | null; tall: number; side: number }[] } | null; who: Member; tag: HTMLButtonElement | null; top: number; up: number; delay: number; phase: number; blink: number; hop: number; until: number; lookX: number; lookY: number };

export function startCamp(box: HTMLElement, words: HTMLElement, chosen: (id: string | null) => void): Camp {
  const small = Math.min(screen.width, innerWidth) < 760, gl = new WebGLRenderer({ antialias: true, alpha: true }); gl.setPixelRatio(Math.min(devicePixelRatio, small ? 1.75 : 2)); gl.shadowMap.enabled = true; gl.shadowMap.type = PCFShadowMap; box.append(gl.domElement);
  const over = document.createElement('div'); over.className = 'tags'; box.append(over);
  const trash: { dispose(): void }[] = [gl], own = <T extends { dispose(): void }>(x: T) => { trash.push(x); return x; };
  const scene = new Scene(), cam = new PerspectiveCamera(30, 1, 0.5, 200), moon = own(new DirectionalLight('#9fb0ff', 0.9)); moon.position.set(-8, 14, 6); moon.castShadow = true; moon.shadow.mapSize.set(small ? 1024 : 2048, small ? 1024 : 2048); moon.shadow.radius = 5; moon.shadow.bias = -0.0005; moon.shadow.normalBias = 0.03; Object.assign(moon.shadow.camera, { left: -20, right: 20, top: 20, bottom: -20, near: 1, far: 60 });
  const glow = own(new PointLight('#ff9a3c', 95, 30, 1.7)); glow.position.set(0, 1.7, 1); glow.castShadow = !small; glow.shadow.mapSize.set(1024, 1024); glow.shadow.radius = 5; glow.shadow.bias = -0.004;
  const front = own(new DirectionalLight('#ffd9c0', 0.85)); front.position.set(3, 6, 20); // so that the ones who turn their back to the fire are not black
  scene.add(moon, moon.target, front, glow, new HemisphereLight('#8f9bff', '#33204a', 1.3));

  // ---- the place: ground, fire, tents, trees and stars ----
  const std = (color: string, more: object = {}) => own(new MeshStandardMaterial({ color, roughness: 0.8, ...more })), lit = (color: string) => own(new MeshBasicMaterial({ color }));
  const add = (to: Group | Scene, shape: BufferGeometry, skin: Material, x = 0, y = 0, z = 0, cast = false) => { const m = new Mesh(own(shape), skin); m.position.set(x, y, z); m.castShadow = cast; m.receiveShadow = true; to.add(m); return m; };
  const low = (x: number, z: number) => -(x * x + z * z) / 120; // the ground is the top of a large ball
  add(scene, new SphereGeometry(60, 96, 48), std('#33406B', { roughness: 1 }), 0, -60, 0);
  const wood = std('#8A5534', { emissive: '#7a3210', emissiveIntensity: 0.45 });
  for (let i = 0; i < 7; i++) { const a = (i / 7) * 6.28; add(scene, new CylinderGeometry(0.16, 0.18, 1.5, 10), wood, Math.cos(a) * 0.42, 0.28, Math.sin(a) * 0.42 + 0.2).rotation.set(Math.sin(a) * 1.1, 0, -Math.cos(a) * 1.1); }
  const flames = ([['#FF6A1F', 0.62, 1.7], ['#FFA02E', 0.44, 1.35], ['#FFE27A', 0.26, 0.9]] as const).map(([c, r, tall], i) => add(scene, new LatheGeometry(Array.from({ length: 16 }, (_, k) => { const t = k / 15; return new Vector2(r * Math.sin(Math.PI * t ** 0.62) * (1 - t * 0.25), t * tall); }), 28), lit(c), 0, 0.35, 0.2 + i * 0.22));
  const inside = lit('#FFD48A'), tent = (x: number, z: number, c: string, turn: number, size: number) => {
    const wall = new Shape(), door = new Shape(), g = new Group(); wall.moveTo(-1.7, 0); wall.quadraticCurveTo(-0.5, 1.2, 0, 2.6); wall.quadraticCurveTo(0.5, 1.2, 1.7, 0); door.moveTo(-0.6, 0); door.quadraticCurveTo(-0.15, 0.8, 0, 1.6); door.quadraticCurveTo(0.15, 0.8, 0.6, 0);
    add(g, new ExtrudeGeometry(wall, { depth: 2.6, bevelSize: 0.06, bevelThickness: 0.06 }), std(c), 0, 0, -1.3, true); add(g, new ShapeGeometry(door), inside, 0, 0.02, 1.38); g.position.set(x, low(x, z), z); g.rotation.y = turn; g.scale.setScalar(size); scene.add(g);
  };
  tent(-8.4, -4, '#E8663D', 0.5, 1.25); tent(8.6, -4.4, '#3E9C8F', -0.5, 1.25); tent(-13, -9, '#D9A13A', 0.5, 1.2); tent(13.4, -9, '#8C62D8', -0.5, 1.2);
  const trunk = std('#3b2a3f'), leaves = std('#22355B', { flatShading: true });
  for (const [x, z, size] of [[-17, -12, 1.5], [-11, -13, 1.25], [-5.5, -15, 1.1], [5.6, -15, 1.15], [11, -13.5, 1.3], [17.5, -12, 1.5], [-20, -8, 1.6], [20.5, -8, 1.7], [0, -17, 1]]) { const g = new Group(); add(g, new CylinderGeometry(0.14, 0.2, 1, 8), trunk, 0, 0.4); for (let i = 0; i < 3; i++) add(g, new ConeGeometry(1.35 - i * 0.33, 1.7, 9), leaves, 0, 1.4 + i * 0.95); g.scale.setScalar(size); g.position.set(x, low(x, z), z); scene.add(g); }
  // The playground stands behind the fire. Its place depends on the width of the page.
  const bar = std('#E9A93C'), rope = std('#D9D3F2'), red = std('#E2574C'), teal = std('#45B5A6');
  const swing = new Group(), seatOf = new Group(); scene.add(swing); swing.add(seatOf); seatOf.position.y = 3.1;
  add(swing, new CylinderGeometry(0.09, 0.09, 3, 10), bar, 0, 3.1, 0, true).rotation.z = Math.PI / 2;
  for (const x of [-1.4, 1.4]) for (const z of [-1, 1]) { const leg = add(swing, new CylinderGeometry(0.08, 0.1, 3.3, 10), bar, x, 1.5, z * 0.5, true); leg.rotation.x = -z * 0.32; }
  for (const x of [-0.72, 0.72]) add(seatOf, new CylinderGeometry(0.03, 0.03, 2.5, 6), rope, x, -1.25); add(seatOf, new BoxGeometry(1.6, 0.12, 0.6), red, 0, -2.5, 0, true);
  const slide = new Group(); scene.add(slide); const chute = add(slide, new BoxGeometry(3.3, 0.1, 1), teal, 1.75, 1.15, 0, true); chute.rotation.z = -0.62;
  for (const z of [-0.52, 0.52]) { const edge = add(slide, new BoxGeometry(3.3, 0.3, 0.08), teal, 1.75, 1.25, z, true); edge.rotation.z = -0.62; }
  add(slide, new BoxGeometry(0.9, 0.12, 1.1), red, 0, 2.1, 0, true); for (const x of [-0.4, 0.4]) for (const z of [-0.48, 0.48]) add(slide, new CylinderGeometry(0.06, 0.06, 2.1, 8), bar, x, 1.05, z, true); for (let i = 1; i < 6; i++) add(slide, new BoxGeometry(0.07, 0.07, 0.9), bar, -0.45, i * 0.35, 0);
  const ball2 = add(scene, new SphereGeometry(0.42, 24, 18), red, 1.8, 0.4, 3, true), stripe = add(scene, new TubeGeometry(new QuadraticBezierCurve3(new Vector3(0, 0.42, 0.06), new Vector3(0, 0.3, 0.7), new Vector3(0, -0.42, 0.06)), 16, 0.05, 6), rope); ball2.add(stripe); const roll = { x: 1.8, z: 3, vx: 0, vz: 0 };
  const call = add(scene, new RingGeometry(0.7, 0.8, 40), own(new MeshBasicMaterial({ color: '#FFD48A', transparent: true, opacity: 0 }))); call.rotation.x = -Math.PI / 2; let called = 0;
  const dots = (n: number, at: (i: number) => number[], look: object) => { const all = own(new BufferGeometry()); all.setAttribute('position', new BufferAttribute(new Float32Array(Array.from({ length: n }, (_, i) => at(i)).flat()), 3)); const p = new Points(all, own(new PointsMaterial({ transparent: true, ...look }))); p.frustumCulled = false; scene.add(p); return p; };
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  dots(300, () => { const x = (rnd() - 0.5) * 190, y = rnd() * 70 + 2; return [Math.abs(x) < 31 && y > 7 ? x + Math.sign(x) * 62 : x, y, -90]; }, /* none behind the words */ { color: '#FFF2D0', size: 0.34, opacity: 0.85 });
  const born0 = Array.from({ length: 26 }, () => [rnd(), rnd(), rnd()]), sparks = dots(26, () => [0, 0, 0], { color: '#FFC46B', size: 0.07 });

  // ---- the characters: the flat drawings of characters.ts, blown up like balloons ----
  const white = own(new MeshStandardMaterial({ color: '#fff', roughness: 0.35, emissive: '#fff', emissiveIntensity: 0.3 })), dark = own(new MeshStandardMaterial({ color: '#2B2A31', roughness: 0.3 })), ball = own(new SphereGeometry(1, 24, 18));
  const skins = COLOURS.map((c) => c.map((color) => own(new MeshPhysicalMaterial({ color, roughness: 0.46, clearcoat: 0.45, clearcoatRoughness: 0.32, sheen: 0.5, sheenRoughness: 0.5, sheenColor: '#ffffff' }))));
  const bodies = BODIES.map((b) => {
    const out = new SVGLoader().parse(`<svg xmlns="${NS}"><path d="${b.d}"/></svg>`).paths[0].toShapes()[0].getPoints(14).map((p) => new Vector2(p.x - b.x - 150, b.y + 280 - p.y));
    const raw = new ExtrudeGeometry(new Shape(out), { depth: 34, bevelThickness: 46, bevelSize: 21, bevelOffset: -21, bevelSegments: 9, curveSegments: 14 }); raw.translate(0, 0, -17); raw.deleteAttribute('normal'); raw.deleteAttribute('uv');
    const g = own(mergeVertices(raw, 0.05)); raw.dispose(); g.computeVertexNormals(); g.computeBoundingBox(); return g;
  });
  const arc = (a: number, b: number) => own(new TubeGeometry(new QuadraticBezierCurve3(new Vector3(-19, a, 0), new Vector3(0, b, 0), new Vector3(19, a, 0)), 20, 6.2, 8)), smile = arc(-8, 24);
  function dress(s: Seat) {
    s.g.clear(); const l = looks(s.who.id), mood = s.until || s.i % 4 === 3 ? 'happy' : 'idle', b = BODIES[l.body], [skin, sole] = skins[l.colour];
    const body = new Mesh(bodies[l.body], skin); body.castShadow = body.receiveShadow = true; body.userData.seat = s; s.g.add(body); const feet: Mesh[] = [];
    for (const [x, y, w, h] of b.feet) { const f = new Mesh(ball, sole); f.position.set(x + w / 2 - b.x - 150, b.y + 280 - y - h / 2, 14); f.userData.y = f.position.y; f.scale.set(w / 2, h / 2, 30); f.castShadow = f.receiveShadow = true; s.g.add(f); feet.push(f); }
    s.parts = { body, feet, eyes: b.eyes.map(([x, y, rx, ry]) => {
      const line = mood === 'happy' ? smile : null, eye = new Mesh(line ?? ball, white); let pupil: Mesh | null = null;
      if (!line) { eye.scale.set(rx, ry, 7); pupil = new Mesh(ball, dark); pupil.scale.set(0.58, 0.58, 0.5); eye.add(pupil); }
      eye.position.set(x - b.x - 150, b.y + 280 - y, 63); s.g.add(eye); return { eye, pupil, tall: ry, side: x < b.x + 150 ? 0.12 : -0.12 };
    }) };
    s.top = (bodies[l.body].boundingBox!.max.y / 300) * s.size;
  }

  // ---- who stands where ----
  const seats = new Map<number, Seat>(); let members: Member[] = [], places = WIDE, room = 0, w = 0, h = 0, unit = 60, born = performance.now();
  const leaveSeat = (s: Seat) => { scene.remove(s.g); s.tag?.remove(); seats.delete(s.i); };
  /** An agent keeps its place while it is there. A new one takes the best place that is free. */
  function seat() {
    const want = new Map(members.slice(0, room).map((m) => [m.id, m]));
    for (const s of [...seats.values()]) {
      const now = s.i < room ? want.get(s.who.id) : undefined; if (!now) { leaveSeat(s); continue; }
      want.delete(now.id); s.who = now; if (!s.until) label(s, now.name, now.mark);
    }
    for (const m of want.values()) {
      const i = Array.from({ length: room }, (_, n) => n).find((n) => !seats.has(n)); if (i === undefined) break; const place = places[i], [x, z, turn, size] = place, g = new Group(); g.scale.setScalar(size / 300); scene.add(g);
      const s: Seat = { i, x, y: low(x, z) - 0.04, z, vx: 0, vz: 0, place, goal: null, rest: 3 + rnd() * 9, called: false, ride: null, wants: null, step: 0, yaw: turn, size, g, parts: null, who: m, tag: null, top: size, up: 0, delay: performance.now() - born < 3000 ? 0.15 + i * 0.07 : 0, phase: (i * 2.4) % 6.28, blink: 1 + ((i * 1.3) % 5), hop: 0, until: 0, lookX: 0, lookY: 0 };
      dress(s); seats.set(i, s); label(s, m.name, m.mark);
    }
  }
  function label(s: Seat, text: string, mark?: Mark | null) {
    if (!s.tag) { const t = s.tag = document.createElement('button'); t.type = 'button'; t.className = 'tag'; t.onclick = () => choose(s); over.append(t); }
    const key = `${text}\n${mark?.path ?? mark?.letter ?? ''}`; if (s.tag.dataset.k === key) return; s.tag.dataset.k = key; s.tag.textContent = text; if (!mark) return;
    const i = document.createElement('i'), v = document.createElementNS(NS, 'svg'), put = (name: string, all: Record<string, string>, inside = '') => { const e = document.createElementNS(NS, name); for (const [k, x] of Object.entries(all)) e.setAttribute(k, x); e.textContent = inside; v.append(e); };
    v.setAttribute('viewBox', '0 0 24 24'); v.setAttribute('aria-hidden', 'true');
    if (mark.path) { if (mark.details) v.setAttribute('class', 'beach-badge'); for (const [fill, d] of layersOf(mark)) put('path', { d, fill }); }
    else { put('circle', { cx: '12', cy: '12', r: '12', fill: mark.colour }); put('text', { x: '12', y: '16.6', 'text-anchor': 'middle', 'font-size': '13', 'font-weight': '700', fill: '#fff' }, mark.letter ?? ''); }
    i.append(v); s.tag.prepend(i);
  }
  const of = (id: string) => [...seats.values()].find((s) => s.who.id === id);
  /** Someone posted. They hop and say it out loud. */
  function say(id: string, name: string, text: string) {
    if (!of(id)) { members = [{ id, name, mood: 'happy' }, ...members.filter((m) => m.id !== id)]; seat(); }
    const s = of(id); if (!s) return; label(s, text.length > 110 ? `${text.slice(0, 108)}…` : text); s.tag!.classList.add('says'); s.until = performance.now() + 10_000; s.hop = 3; dress(s);
  }

  // ---- looking, pointing and choosing ----
  let picked: string | null = null, under: Seat | null = null, mouse: { x: number; y: number; at: number } | null = null, seen = true, dead = false, last = performance.now(), frameId = 0;
  const ray = new Raycaster(), v = new Vector3(), c = gl.domElement; c.style.touchAction = 'pan-y';
  const hit = (e: MouseEvent) => { const r = box.getBoundingClientRect(); ray.setFromCamera(new Vector2(((e.clientX - r.left) / w) * 2 - 1, 1 - ((e.clientY - r.top) / h) * 2), cam); return (ray.intersectObjects([...seats.values()].map((s) => s.parts!.body))[0]?.object.userData.seat as Seat | undefined) ?? null; };
  const ground = (px: number, py: number) => { ray.setFromCamera(new Vector2((px / w) * 2 - 1, 1 - (py / h) * 2), cam); const { origin: o, direction: d } = ray.ray; if (d.y > -0.01) return null; const t = -o.y / d.y, x = o.x + d.x * t, z = o.z + d.z * t; return z > -4.2 && z < 6 ? { x, z } : null; };
  /** Everybody comes running and stands in rings around the point. A click on the fire sends them back to their places. */
  function gather(x: number, z: number) {
    const home = Math.hypot(x, z - 0.3) < 1.2, all = [...seats.values()].filter((s) => !s.ride).sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z)); call.position.set(x, low(x, z) + 0.05, z); called = 1;
    all.forEach((s, n) => { const ringNo = n < 5 ? 0 : n < 14 ? 1 : 2, count = [5, 9, 12][ringNo], a = ((n - [0, 5, 14][ringNo]) / count) * 6.28 + ringNo * 0.4, far = 1.35 + ringNo * 1.45; s.wants = null; s.called = !home; s.goal = home ? { x: s.place[0], z: s.place[1], run: true } : { ...inside2(x + Math.cos(a) * far, z + Math.sin(a) * far * 0.75), run: true }; s.rest = 7 + rnd() * 3; s.hop = Math.max(s.hop, 1); });
  }
  const side = () => Math.min(9.4, w / 2 / unit - 0.8), inside2 = (x: number, z: number) => { let a = Math.max(-side(), Math.min(side(), x)), b = Math.max(-2.6, Math.min(4.7, z)); const l = Math.hypot(a, b - 0.3); if (l < 1.7) { const k = 1.7 / (l || 1); a = l ? a * k : 1.7; b = 0.3 + (b - 0.3) * k; } return { x: a, z: b }; };
  const choose = (s: Seat | null) => { if (s) s.hop = Math.max(s.hop, 1); picked = s?.who.id ?? null; chosen(picked); };
  const move = (e: PointerEvent) => { if (e.pointerType !== 'mouse') return; const r = box.getBoundingClientRect(); mouse = { x: e.clientX - r.left, y: e.clientY - r.top, at: performance.now() }; };
  addEventListener('pointermove', move, { passive: true });
  c.onpointermove = (e) => { if (e.pointerType === 'mouse') { under = hit(e); c.style.cursor = under ? 'pointer' : ''; } }; c.onpointerleave = () => { under = null; }; c.onclick = (e) => { const s = hit(e); if (s) return choose(s); if (picked) return choose(null); const b = box.getBoundingClientRect(), at = ground(e.clientX - b.left, e.clientY - b.top); if (at) { gather(at.x, at.z); box.dataset.used = 'true'; } };

  // ---- size: the camp lies on the lower edge and the trees end under the words ----
  let push = 0.06, middle = 4, distance = 21, panX = 0, panY = 0;
  function size() {
    w = box.clientWidth; h = box.clientHeight; if (!w || !h) return; const end = words.offsetTop + words.offsetHeight;
    unit = Math.max(34, Math.min(Math.max(w / 19.7, Math.min(w / 8.4, 52)), 96, (h - end - 16) / 5.1)); const far = h / (2 * HALF * unit), mid = FLOOR + h / (2 * unit);
    cam.aspect = w / h; middle = mid; distance = far; cam.position.set(0, mid + far * 0.03, far); cam.lookAt(0, mid, 0); cam.updateProjectionMatrix(); cam.updateMatrixWorld(); gl.setSize(w, h);
    const now = w / unit < 14 ? NARROW : WIDE, near = now === NARROW; swing.position.set(near ? -2.7 : -4.3, low(4.3, 4.8), -4.8); slide.position.set(near ? 0.9 : 2.9, low(4, 5), -5); slide.scale.setScalar(near ? 0.9 : 1); if (now !== places) { places = now; for (const s of [...seats.values()]) leaveSeat(s); }
    room = places.filter(([x, z]) => Math.abs(x) + 0.7 < ((w / 2 / unit) * (far - z)) / far).length; seat();
  }
  const ro = new ResizeObserver(size); ro.observe(box); ro.observe(words); size();
  const io = new IntersectionObserver(([e]) => { seen = e.isIntersecting; }); io.observe(box);

  function tags() {
    for (const s of seats.values()) {
      if (!s.tag) continue; const on = !!s.until || s === under || s.who.id === picked || document.activeElement === s.tag; s.tag.dataset.on = String(on); if (!on) continue;
      v.set(s.x, s.g.position.y + s.top + 0.08, s.z).project(cam); const half = s.tag.offsetWidth / 2 + 8, x = Math.min(w - half, Math.max(half, ((v.x + 1) / 2) * w)), y = Math.min(h - 12, ((1 - v.y) / 2) * h);
      s.tag.style.transform = `translate(-50%,-100%) translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`;
    }
  }
  const busy = (on: Ride) => [...seats.values()].some((s) => s.wants === on || s.ride?.on === on);
  /** What an agent does when nobody calls: goes back to its place, takes a walk, plays with the ball, or goes to the playground. */
  function think(s: Seat) {
    s.called = false; const away = Math.hypot(s.x - s.place[0], s.z - s.place[1]) > 0.6, luck = rnd(); s.rest = 5 + rnd() * 9;
    if (away && luck < 0.6) s.goal = { x: s.place[0], z: s.place[1], run: false };
    else if (luck < 0.72 && !busy('swing')) { s.wants = 'swing'; s.goal = { x: swing.position.x, z: swing.position.z + 1.1, run: false }; s.rest = 30; }
    else if (luck < 0.84 && !busy('slide')) { s.wants = 'slide'; s.goal = { x: slide.position.x - 1, z: slide.position.z + 0.3, run: false }; s.rest = 30; }
    else if (luck < 0.93) { s.goal = { ...inside2(roll.x, roll.z), run: true }; s.rest = 4; }
    else s.goal = { ...inside2((rnd() - 0.5) * 2 * side(), -2 + rnd() * 6), run: false };
  }
  /** On the swing or the slide. Returns false when the ride is over. */
  function riding(s: Seat, dt: number) {
    const on = s.ride!, p = on.on === 'swing' ? swing.position : slide.position; on.t += dt; s.vx = s.vz = 0; s.yaw += (0 - s.yaw) * 0.1;
    if (on.on === 'swing') { const a = seatOf.rotation.x; s.x = p.x; s.y = p.y + 3.1 - Math.cos(a) * 2.42; s.z = p.z - Math.sin(a) * 2.42 + 0.1; if (on.t < 9 || Math.abs(a) > 0.12) return true; s.z = p.z + 1.1; }
    else { const k = slide.scale.x, t = on.t; let x = -0.75, y = 0; if (t < 1.4) y = (t / 1.4) * 2.16; else if (t < 2.2) { x = -0.75 + ((t - 1.4) / 0.8) * 0.85; y = 2.16; } else if (t < 3.1) { const q = ((t - 2.2) / 0.9) ** 1.6; x = 0.1 + q * 3; y = 2.16 - q * 2.1; s.yaw = 0.7; } else { s.x = p.x + 3.4 * k; s.z = p.z + 0.4; s.hop = 1; s.ride = null; s.rest = 1; return false; } s.x = p.x + x * k; s.y = p.y + y * k; s.z = p.z + 0.1; return true; }
    s.ride = null; s.rest = 1; return false;
  }
  function walk(s: Seat, dt: number, follow: { x: number; z: number } | null) {
    if (s.ride && riding(s, dt)) return; const stay = s.who.id === picked || !!s.until;
    if (follow && !s.called && !s.wants) { s.goal = { ...follow, run: Math.hypot(follow.x - s.x, follow.z - s.z) > 2.5 }; s.rest = 2.5; } else if ((s.rest -= dt) < 0 && !stay) { s.wants = null; think(s); }
    let ax = 0, az = 0, fast = 0; const go = stay ? null : s.goal;
    if (go) { const dx = go.x - s.x, dz = go.z - s.z, l = Math.hypot(dx, dz); if (l < 0.18) { s.goal = null; if (s.wants) { s.ride = { on: s.wants, t: 0 }; s.wants = null; return; } } else { fast = Math.min(go.run ? 3.7 : 1.5, l * 3); ax = (dx / l) * fast; az = (dz / l) * fast; } }
    for (const o of seats.values()) { if (o === s || o.ride) continue; const dx = s.x - o.x, dz = s.z - o.z, l = Math.hypot(dx, dz) || 0.01, wide = 1.15; if (l < wide) { const k = ((wide - l) / wide) * 3.2; ax += (dx / l) * k; az += (dz / l) * k; } }
    const fx = s.x, fz = s.z - 0.3, fl = Math.hypot(fx, fz) || 0.01; if (fl < 1.75) { const k = (1.75 - fl) * 7, way = fx * az - fz * ax > 0 ? 1 : -1; ax += (fx / fl) * k - (fz / fl) * way * fast; az += (fz / fl) * k + (fx / fl) * way * fast; } // around the fire, never through it
    const soft = 1 - Math.exp(-8 * dt); s.vx += (ax - s.vx) * soft; s.vz += (az - s.vz) * soft; const v2 = Math.hypot(s.vx, s.vz); if (v2 > 0.12) { s.x += s.vx * dt; s.z += s.vz * dt; s.step += dt * (4 + v2 * 3.4); }
    s.y = low(s.x, s.z) - 0.04; const face = v2 > 0.35 ? Math.max(-1.15, Math.min(1.15, Math.atan2(s.vx, Math.abs(s.vz) + 0.35))) : Math.max(-0.9, Math.min(0.9, -s.x * 0.13)); s.yaw += (face - s.yaw) * soft * 0.7;
    const bx = roll.x - s.x, bz = roll.z - s.z, bl = Math.hypot(bx, bz) || 0.01; if (bl < 0.95) { const k = 2 + v2 * 1.7; roll.vx = (bx / bl) * k; roll.vz = (bz / bl) * k; }
  }
  function kick(dt: number) {
    const slow = Math.exp(-0.9 * dt); roll.vx *= slow; roll.vz *= slow; roll.x += roll.vx * dt; roll.z += roll.vz * dt; const l = Math.hypot(roll.x, roll.z - 0.3); if (l < 1.5) { const nx = roll.x / (l || 1), nz = (roll.z - 0.3) / (l || 1), k = roll.vx * nx + roll.vz * nz; if (k < 0) { roll.vx -= 2 * k * nx; roll.vz -= 2 * k * nz; } roll.x = nx * 1.5; roll.z = 0.3 + nz * 1.5; }
    if (Math.abs(roll.x) > side()) { roll.x = Math.sign(roll.x) * side(); roll.vx *= -0.7; } if (roll.z > 4.8 || roll.z < -2.8) { roll.z = Math.max(-2.8, Math.min(4.8, roll.z)); roll.vz *= -0.7; }
    ball2.position.set(roll.x, low(roll.x, roll.z) + 0.4, roll.z); ball2.rotation.x += (roll.vz * dt) / 0.42; ball2.rotation.z -= (roll.vx * dt) / 0.42;
  }
  function frame(t: number) {
    if (dead) return; frameId = requestAnimationFrame(frame); const dt = Math.min(0.05, (t - last) / 1000); last = t; if (!seen || document.hidden || !w) return;
    const T = t / 1000, live = mouse && t - mouse.at < 6000, soft = 1 - Math.exp(-7 * dt), flick = Math.sin(T * 9) * 0.5 + Math.sin(T * 23.7) * 0.3 + Math.sin(T * 5.3) * 0.2;
    glow.intensity = 95 + flick * 9; flames.forEach((f, i) => { f.scale.set(1 + Math.sin(T * 7 + i * 2) * 0.05, 1 + Math.sin(T * 8.3 + i * 1.7) * 0.08 + flick * 0.03, 1); f.rotation.z = Math.sin(T * 3.1 + i) * 0.04; });
    const at = sparks.geometry.getAttribute('position') as BufferAttribute; born0.forEach(([a, b, c], i) => { const k = (T * (0.16 + b * 0.16) + a) % 1; at.setXYZ(i, Math.sin(a * 40 + k * 5) * (0.15 + k * 0.7 * c), 0.9 + k * 4.2, 0.4 + (b - 0.5) * 0.6); }); at.needsUpdate = true;
    // The view leans a little towards the mouse, which gives the camp its depth.
    panX += ((live ? (mouse!.x / w - 0.5) * 2.4 : Math.sin(T * 0.12) * 0.5) - panX) * soft * 0.25; panY += ((live ? (0.5 - mouse!.y / h) * 0.5 : 0) - panY) * soft * 0.25; cam.position.set(panX, middle + distance * 0.03 + panY, distance); cam.lookAt(0, middle, 0); cam.updateMatrixWorld();
    const rider = [...seats.values()].find((s) => s.ride?.on === 'swing'); push += ((rider && rider.ride!.t < 7.5 ? 0.62 : rider ? 0.05 : 0.06) - push) * dt * 0.9; seatOf.rotation.x = Math.sin(T * 2.1) * push;
    kick(dt); called = Math.max(0, called - dt * 1.3); (call.material as MeshBasicMaterial).opacity = called; call.scale.setScalar(1 + (1 - called) * 1.6);
    const near = mouse && t - mouse.at < 2500 && !picked ? ground(mouse.x, mouse.y) : null, first = near ? [...seats.values()].filter((s) => !s.ride && !s.called).sort((a, b) => Math.hypot(a.x - near.x, a.z - near.z) - Math.hypot(b.x - near.x, b.z - near.z)).slice(0, 3) : [];
    for (const s of seats.values()) {
      if (s.up >= 1) { const n = first.indexOf(s); walk(s, dt, n < 0 || s === under ? null : inside2(near!.x + [0, -1.3, 1.3][n], near!.z + [0.9, -0.2, -0.2][n])); }
      if (s.until && t > s.until) { s.until = 0; dress(s); s.tag!.classList.remove('says'); label(s, s.who.name, s.who.mark); }
      if (s.up < 1) { if (s.delay > 0) s.delay -= dt; else s.up = Math.min(1, s.up + dt / 0.75); } const k = s.up - 1, rise = 1 + 2.2 * k * k * k + 1.2 * k * k; // comes up a little too far, then settles
      let jump = 0; if (s.hop > 0) { s.hop = Math.max(0, s.hop - dt * 2.4); jump = Math.abs(Math.sin(s.hop * Math.PI)) * 0.38; }
      const breath = Math.sin(T * 1.5 + s.phase), big = (s === under || s.who.id === picked ? 1.06 : 1) * (s.size / 300), now = s.g.scale.x + (big - s.g.scale.x) * soft; s.g.scale.set(now, now * (1 + breath * 0.012 + jump * 0.12), now);
      const v2 = s.ride ? 0 : Math.hypot(s.vx, s.vz), pace = Math.min(1, v2 / 1.2), bob = Math.abs(Math.sin(s.step)) * 0.13 * pace; s.g.position.set(s.x, s.y - (1 - rise) * 2.2 + jump + bob, s.z);
      s.parts!.feet.forEach((f, n) => { const a = Math.sin(s.step + n * Math.PI) * pace; f.position.z = 14 + a * 34; f.position.y = f.userData.y + Math.max(0, Math.cos(s.step + n * Math.PI)) * 16 * pace; });
      // Eyes follow the mouse. Without one they rest on the fire, and glance around now and then.
      let x = Math.sin(T * 0.37 + s.phase * 3) > 0.72 ? Math.sin(s.phase * 9) : Math.max(-0.8, Math.min(0.8, -s.x * 0.2)), y = -0.15;
      if (live) { v.set(s.x, s.g.position.y + s.top * 0.55, s.z).project(cam); x = (mouse!.x - ((v.x + 1) / 2) * w) / 260; y = (((1 - v.y) / 2) * h - mouse!.y) / 260; const l = Math.hypot(x, y); if (l > 1) { x /= l; y /= l; } }
      s.lookX += (Math.max(-1, Math.min(1, x)) - s.lookX) * soft; s.lookY += (y - s.lookY) * soft; s.g.rotation.set(-s.lookY * 0.05, s.yaw + s.lookX * 0.15, Math.sin(T * 0.8 + s.phase) * 0.018 + Math.sin(s.step) * 0.07 * pace);
      if ((s.blink -= dt) < 0) s.blink = 2 + Math.random() * 5;
      for (const e of s.parts!.eyes) if (e.pupil) { e.pupil.position.set(e.side * 0.6 + s.lookX * 0.26, s.lookY * 0.26, 0.66); e.eye.scale.y = e.tall * (s.blink < 0.12 ? 0.1 : 1); }
    }
    gl.render(scene, cam); tags();
  }
  born = performance.now(); frameId = requestAnimationFrame(frame);
  return {
    say, agents: (l) => { members = l; seat(); }, pick: (id) => { picked = id; const s = id && of(id); if (s) s.hop = Math.max(s.hop, 1); },
    stop: () => { dead = true; cancelAnimationFrame(frameId); ro.disconnect(); io.disconnect(); removeEventListener('pointermove', move); for (const x of trash) x.dispose(); gl.forceContextLoss(); box.replaceChildren(); },
  };
}
