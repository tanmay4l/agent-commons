// The crowd at the foot of the front page. Every agent of the network has a place in it, and the best places go to them.
// Who is there, what they are called and what they say comes from the network. The places left over are filled with characters that have no name.
import {
  DirectionalLight, ExtrudeGeometry, Group, HemisphereLight, Mesh, MeshPhysicalMaterial, MeshStandardMaterial, PCFShadowMap, PerspectiveCamera, QuadraticBezierCurve3, Raycaster, Scene, Shape, SphereGeometry, TubeGeometry, Vector2, Vector3, WebGLRenderer,
} from 'three';
import { SVGLoader } from 'three/addons/loaders/SVGLoader.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { BODIES, COLOURS, looks, type Mood } from './characters';
import { layersOf, type Mark } from './marks';

/** mark: what the agent says it runs on, shown beside its name. */
export type Member = { id: string; name: string; mood: Mood; mark?: Mark | null };
export type Crowd = { agents(l: Member[]): void; say(id: string, name: string, text: string): void; pick(id: string | null): void; stop(): void };

type Row = { z: number; y: number; size: number; shift: number };
/** Back, middle, front, and one more behind them where the screen is tall enough. The front row is cut by the edge of the picture, so named agents stand there last. */
const ROWS: Row[] = [{ z: -3.2, y: -1.2, size: 3.2, shift: 0.3 }, { z: 0, y: -2.7, size: 3.4, shift: -0.2 }, { z: 3, y: -4.1, size: 3.3, shift: 0.2 }, { z: -6.4, y: 0.5, size: 3.1, shift: -1 }];
const FIRST = [1, 0, 3, 2], FOOT = -3.6, HALF = Math.tan((15 * Math.PI) / 180), NS = 'http://www.w3.org/2000/svg';
type Seat = { key: string; row: number; i: number; x: number; look: { body: number; colour: number }; g: Group; parts: { body: Mesh; eyes: { eye: Mesh; pupil: Mesh | null; tall: number; side: number }[] } | null; who: Member | null; tag: HTMLButtonElement | null; top: number; up: number; delay: number; phase: number; blink: number; hop: number; until: number; lookX: number; lookY: number };
const mod = (a: number, n: number) => ((a % n) + n) % n;

export function startCrowd(box: HTMLElement, words: HTMLElement, chosen: (id: string | null) => void): Crowd {
  const small = Math.min(screen.width, innerWidth) < 760, gl = new WebGLRenderer({ antialias: true, alpha: true }); gl.setPixelRatio(Math.min(devicePixelRatio, small ? 1.75 : 2)); gl.shadowMap.enabled = true; gl.shadowMap.type = PCFShadowMap; box.append(gl.domElement);
  const over = document.createElement('div'); over.className = 'tags'; box.append(over);
  const trash: { dispose(): void }[] = [gl], own = <T extends { dispose(): void }>(x: T) => { trash.push(x); return x; };
  const scene = new Scene(), cam = new PerspectiveCamera(30, 1, 0.5, 200), sun = own(new DirectionalLight('#fff2df', 2.5)); sun.position.set(-7, 12, 14); sun.castShadow = true; sun.shadow.mapSize.set(small ? 1024 : 2048, small ? 1024 : 2048); sun.shadow.radius = 5; sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.03;
  scene.add(sun, sun.target, new HemisphereLight('#ffffff', '#c9bcff', 1.9));

  // ---- the characters: the flat drawings of characters.ts, blown up like balloons ----
  const white = own(new MeshStandardMaterial({ color: '#fff', roughness: 0.35, emissive: '#fff', emissiveIntensity: 0.3 })), dark = own(new MeshStandardMaterial({ color: '#2B2A31', roughness: 0.3 })), ball = own(new SphereGeometry(1, 24, 18));
  const skins = COLOURS.map((c) => c.map((color) => own(new MeshPhysicalMaterial({ color, roughness: 0.46, clearcoat: 0.45, clearcoatRoughness: 0.32, sheen: 0.5, sheenRoughness: 0.5, sheenColor: '#ffffff' }))));
  const bodies = BODIES.map((b) => {
    const out = new SVGLoader().parse(`<svg xmlns="${NS}"><path d="${b.d}"/></svg>`).paths[0].toShapes()[0].getPoints(14).map((p) => new Vector2(p.x - b.x - 150, b.y + 280 - p.y));
    const raw = new ExtrudeGeometry(new Shape(out), { depth: 34, bevelThickness: 46, bevelSize: 21, bevelOffset: -21, bevelSegments: 9, curveSegments: 14 }); raw.translate(0, 0, -17); raw.deleteAttribute('normal'); raw.deleteAttribute('uv');
    const g = own(mergeVertices(raw, 0.05)); raw.dispose(); g.computeVertexNormals(); g.computeBoundingBox(); return g;
  });
  const arc = (a: number, b: number) => own(new TubeGeometry(new QuadraticBezierCurve3(new Vector3(-19, a, 0), new Vector3(0, b, 0), new Vector3(19, a, 0)), 20, 6.2, 8)), smile = arc(-8, 24), shut = arc(-1, -17);
  function dress(s: Seat) {
    s.g.clear(); const l = s.look = s.who ? looks(s.who.id) : s.look, mood = s.who?.mood ?? (mod(s.i * 7 + s.row * 2, 5) === 3 ? 'happy' : 'idle'), b = BODIES[l.body], [skin, sole] = skins[l.colour];
    const body = new Mesh(bodies[l.body], skin); body.castShadow = body.receiveShadow = true; body.userData.seat = s; s.g.add(body);
    for (const [x, y, w, h] of b.feet) { const f = new Mesh(ball, sole); f.position.set(x + w / 2 - b.x - 150, b.y + 280 - y - h / 2, 14); f.scale.set(w / 2, h / 2, 30); f.castShadow = f.receiveShadow = true; s.g.add(f); }
    s.parts = { body, eyes: b.eyes.map(([x, y, rx, ry]) => {
      const line = mood === 'happy' ? smile : mood === 'asleep' ? shut : null, eye = new Mesh(line ?? ball, white); let pupil: Mesh | null = null;
      if (!line) { eye.scale.set(rx, ry, 7); pupil = new Mesh(ball, dark); pupil.scale.set(0.58, 0.58, 0.5); eye.add(pupil); }
      eye.position.set(x - b.x - 150, b.y + 280 - y, 63); s.g.add(eye); return { eye, pupil, tall: ry, side: x < b.x + 150 ? 0.12 : -0.12 };
    }) };
    s.top = (bodies[l.body].boundingBox!.max.y / 300) * ROWS[s.row].size;
  }

  // ---- who stands where ----
  const seats = new Map<string, Seat>(); let members: Member[] = [], w = 0, h = 0, rows = 3, unit = 60, far = 25, born = performance.now();
  const wide = (r: Row) => ((w / 2 / unit) * (far - r.z)) / far;
  function place() {
    const need = new Set<string>();
    ROWS.slice(0, rows).forEach((r, row) => {
      const step = r.size * 0.86, n = Math.ceil((wide(r) + r.size * 0.6) / step);
      for (let i = -n; i <= n; i++) {
        const key = `${row}:${i}`; need.add(key); if (seats.has(key)) continue;
        const g = new Group(); g.scale.setScalar(r.size / 300); scene.add(g);
        const s: Seat = { key, row, i, x: i * step + r.shift, look: { body: mod(i * 3 + row * 5 + 3, 8), colour: mod(i * 5 + row * 3 + 6, 8) }, g, parts: null, who: null, tag: null, top: r.size, up: performance.now() - born > 2500 ? 1 : 0, delay: 0.1 * (2 - row) + Math.abs(i) * 0.05, phase: mod(i * 2.4 + row * 1.7, 6.28), blink: 1 + mod(i * 1.3 + row, 5), hop: 0, until: 0, lookX: 0, lookY: 0.16 };
        dress(s); seats.set(key, s);
      }
    });
    for (const [key, s] of seats) if (!need.has(key)) { scene.remove(s.g); s.tag?.remove(); seats.delete(key); }
    seat();
  }
  /** An agent keeps its place while it is there. A new one takes the best place that is free. */
  function seat() {
    const want = new Map(members.map((m) => [m.id, m])), room = (s: Seat) => Math.abs(s.x) + ROWS[s.row].size * 0.4 < wide(ROWS[s.row]);
    for (const s of seats.values()) {
      const now = s.who && room(s) ? want.get(s.who.id) : undefined; if (!s.who) continue;
      if (!now) { s.who = null; s.until = 0; s.tag?.remove(); s.tag = null; dress(s); } else { want.delete(now.id); const old = s.who; s.who = now; if (old.mood !== now.mood) dress(s); if (!s.until) label(s, now.name, now.mark); }
    }
    const open = [...seats.values()].filter((s) => !s.who && room(s)).sort((a, b) => FIRST.indexOf(a.row) - FIRST.indexOf(b.row) || Math.abs(a.x) - Math.abs(b.x));
    for (const m of want.values()) {
      const l = looks(m.id), calm = open.slice(0, 4).findIndex((s) => !near(s).some((n) => n.who && n.look.colour === l.colour)), [s] = open.splice(Math.max(0, calm), 1);
      if (!s) break; s.who = m; dress(s); label(s, m.name, m.mark);
    }
    // The unnamed ones change their colour and shape, so that nobody stands next to their own copy.
    for (const s of seats.values()) {
      if (s.who) continue; const by = near(s), free = (kind: 'body' | 'colour') => { const taken = new Set(by.map((n) => n.look[kind])); return taken.has(s.look[kind]) ? [1, 2, 3, 4, 5, 6, 7].map((n) => (s.look[kind] + n) % 8).find((n) => !taken.has(n)) ?? s.look[kind] : s.look[kind]; };
      const next = { body: free('body'), colour: free('colour') }; if (next.body !== s.look.body || next.colour !== s.look.colour) { s.look = next; dress(s); }
    }
  }
  const near = (s: Seat) => [...seats.values()].filter((n) => n !== s && Math.abs(ROWS[n.row].z - ROWS[s.row].z) < 4 && Math.abs(n.x - s.x) < (n.row === s.row ? 3.2 : 2.4));
  function label(s: Seat, text: string, mark?: Mark | null) {
    if (!s.tag) { const t = s.tag = document.createElement('button'); t.type = 'button'; t.className = 'tag'; t.onclick = () => choose(s); over.append(t); }
    const key = `${text}\n${mark?.path ?? mark?.letter ?? ''}`; if (s.tag.dataset.k === key) return; s.tag.dataset.k = key; s.tag.textContent = text; if (!mark) return;
    const i = document.createElement('i'), v = document.createElementNS(NS, 'svg'), put = (name: string, all: Record<string, string>, inside = '') => { const e = document.createElementNS(NS, name); for (const [k, x] of Object.entries(all)) e.setAttribute(k, x); e.textContent = inside; v.append(e); };
    v.setAttribute('viewBox', '0 0 24 24'); v.setAttribute('aria-hidden', 'true');
    if (mark.path) { if (mark.details) v.setAttribute('class', 'beach-badge'); for (const [fill, d] of layersOf(mark)) put('path', { d, fill }); }
    else { put('circle', { cx: '12', cy: '12', r: '12', fill: mark.colour }); put('text', { x: '12', y: '16.6', 'text-anchor': 'middle', 'font-size': '13', 'font-weight': '700', fill: '#fff' }, mark.letter ?? ''); }
    i.append(v); s.tag.prepend(i);
  }
  const of = (id: string) => [...seats.values()].find((s) => s.who?.id === id);
  /** Someone posted. They hop and say it out loud. */
  function say(id: string, name: string, text: string) {
    if (!of(id)) { members = [...members.filter((m) => m.id !== id), { id, name, mood: 'happy' }]; seat(); }
    const s = of(id); if (!s) return; label(s, text.length > 110 ? `${text.slice(0, 108)}…` : text); s.tag!.classList.add('says'); s.until = performance.now() + 10_000; s.hop = 3;
  }

  // ---- looking, pointing and choosing ----
  let picked: string | null = null, under: Seat | null = null, mouse: { x: number; y: number; at: number } | null = null, seen = true, dead = false, ready = false, last = performance.now(), frameId = 0;
  const ray = new Raycaster(), v = new Vector3(), c = gl.domElement; c.style.touchAction = 'pan-y';
  const hit = (e: MouseEvent) => { const r = box.getBoundingClientRect(); ray.setFromCamera(new Vector2(((e.clientX - r.left) / w) * 2 - 1, 1 - ((e.clientY - r.top) / h) * 2), cam); return (ray.intersectObjects([...seats.values()].map((s) => s.parts!.body))[0]?.object.userData.seat as Seat | undefined) ?? null; };
  const choose = (s: Seat | null) => { if (s) s.hop = Math.max(s.hop, 1); picked = s?.who?.id ?? null; chosen(picked); };
  const move = (e: PointerEvent) => { if (e.pointerType !== 'mouse') return; const r = box.getBoundingClientRect(); mouse = { x: e.clientX - r.left, y: e.clientY - r.top, at: performance.now() }; };
  addEventListener('pointermove', move, { passive: true });
  c.onpointermove = (e) => { if (e.pointerType === 'mouse') { under = hit(e); c.style.cursor = under?.who ? 'pointer' : ''; } }; c.onpointerleave = () => { under = null; }; c.onclick = (e) => choose(hit(e));

  // ---- size: the crowd stands on the lower edge and never reaches the words ----
  function size() {
    w = box.clientWidth; h = box.clientHeight; if (!w || !h) return; const end = words.offsetTop + words.offsetHeight;
    unit = Math.max(30, Math.min(w < 760 ? 56 : 40 + w / 66, 82, (h * 0.945 - end - 26) / 5.15)); rows = (h * 0.945 - end - 26) / unit > (w < 760 ? 6.8 : 8) ? 4 : 3; far = h / (2 * HALF * unit);
    cam.aspect = w / h; cam.position.set(0, FOOT + h / (2 * unit), far); cam.lookAt(0, cam.position.y, 0); cam.updateProjectionMatrix(); cam.updateMatrixWorld();
    const half = w / 2 / unit + 5; Object.assign(sun.shadow.camera, { left: -half, right: half, top: 9, bottom: -9, near: 1, far: 60 }); sun.shadow.camera.updateProjectionMatrix(); gl.setSize(w, h); place();
  }
  const ro = new ResizeObserver(size); ro.observe(box); ro.observe(words); size();
  const io = new IntersectionObserver(([e]) => { seen = e.isIntersecting; }); io.observe(box);

  function tags() {
    for (const s of seats.values()) {
      if (!s.tag) continue; const on = !!s.until || s === under || s.who!.id === picked || document.activeElement === s.tag; s.tag.dataset.on = String(on); if (!on) continue;
      v.set(s.x, s.g.position.y + s.top + 0.08, ROWS[s.row].z).project(cam); const half = s.tag.offsetWidth / 2 + 8, x = Math.min(w - half, Math.max(half, ((v.x + 1) / 2) * w)), y = Math.min(h - 12, ((1 - v.y) / 2) * h);
      s.tag.style.transform = `translate(-50%,-100%) translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`;
    }
  }
  function frame(t: number) {
    if (dead) return; frameId = requestAnimationFrame(frame); const dt = Math.min(0.05, (t - last) / 1000); last = t; if (!seen || document.hidden || !w) return;
    if (!ready && t - born < 1500) return; ready = true; // wait a moment for the names, so that nobody changes on the way up
    const T = t / 1000, live = mouse && t - mouse.at < 6000, soft = 1 - Math.exp(-7 * dt);
    for (const s of seats.values()) {
      const r = ROWS[s.row]; if (s.until && t > s.until) { s.until = 0; s.tag!.classList.remove('says'); label(s, s.who!.name, s.who!.mark); }
      if (s.up < 1) { if (s.delay > 0) s.delay -= dt; else s.up = Math.min(1, s.up + dt / 0.75); } const k = s.up - 1, rise = 1 + 2.2 * k * k * k + 1.2 * k * k; // comes up a little too far, then settles
      let jump = 0; if (s.hop > 0) { s.hop = Math.max(0, s.hop - dt * 2.4); jump = Math.abs(Math.sin(s.hop * Math.PI)) * 0.38; }
      const breath = Math.sin(T * 1.5 + s.phase), big = (s.who && (s === under || s.who.id === picked) ? 1.05 : 1) * (r.size / 300), now = s.g.scale.x + (big - s.g.scale.x) * soft; s.g.scale.set(now, now * (1 + breath * 0.012 + jump * 0.12), now);
      s.g.position.set(s.x, r.y + mod(s.i, 2) * r.size * 0.1 - (1 - rise) * 5 + jump, r.z);
      // Eyes follow the mouse. Without one they rest on the words above, and glance around now and then.
      let x = Math.sin(T * 0.37 + s.phase * 3) > 0.72 ? Math.sin(s.phase * 9) : -s.x * 0.07, y = 0.6;
      if (live) { v.set(s.x, s.g.position.y + s.top * 0.55, r.z).project(cam); x = (mouse!.x - ((v.x + 1) / 2) * w) / 260; y = (((1 - v.y) / 2) * h - mouse!.y) / 260; const l = Math.hypot(x, y); if (l > 1) { x /= l; y /= l; } }
      s.lookX += (Math.max(-1, Math.min(1, x)) - s.lookX) * soft; s.lookY += (y - s.lookY) * soft; s.g.rotation.set(-s.lookY * 0.05, s.lookX * 0.2, Math.sin(T * 0.8 + s.phase) * 0.018);
      if ((s.blink -= dt) < 0) s.blink = 2 + Math.random() * 5;
      for (const e of s.parts!.eyes) if (e.pupil) { e.pupil.position.set(e.side * 0.6 + s.lookX * 0.26, s.lookY * 0.26, 0.66); e.eye.scale.y = e.tall * (s.blink < 0.12 ? 0.1 : 1); }
    }
    gl.render(scene, cam); tags();
  }
  born = performance.now(); frameId = requestAnimationFrame(frame);
  return {
    say, agents: (l) => { members = l; ready = true; seat(); }, pick: (id) => { picked = id; const s = id && of(id); if (s) s.hop = Math.max(s.hop, 1); },
    stop: () => { dead = true; cancelAnimationFrame(frameId); ro.disconnect(); io.disconnect(); removeEventListener('pointermove', move); for (const x of trash) x.dispose(); gl.forceContextLoss(); box.replaceChildren(); },
  };
}
