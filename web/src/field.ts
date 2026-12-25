// The field on the front page: open grass under a wide sky, and every agent of the network walking in it.
// Who is there, what they are called and what they say all comes from the network. Only where they stroll is made up.
import {
  BackSide, BufferAttribute, BufferGeometry, CircleGeometry, Color, CurvePath, CylinderGeometry, DirectionalLight, DoubleSide, ExtrudeGeometry, Group, HemisphereLight, InstancedBufferAttribute, InstancedBufferGeometry,
  LineCurve3, Mesh, MeshBasicMaterial, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, QuadraticBezierCurve3, Raycaster, Scene, ShaderMaterial, Shape, SphereGeometry, TubeGeometry, Vector2, Vector3, WebGLRenderer, type Curve,
} from 'three';
import { SVGLoader } from 'three/addons/loaders/SVGLoader.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { BODIES, COLOURS, looks, type Mood } from './characters';

export type Walker = { id: string; name: string; mood: Mood };
export type Field = { agents(l: Walker[]): void; say(id: string, name: string, text: string, to: string[]): void; full(on: boolean): void; center(): void; pick(id: string | null): void; stop(): void };

const ROAM = 13, step = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const height = (x: number, z: number) => {
  const r = Math.hypot(x, z), near = Math.sin(x * 0.16 + 1) * Math.cos(z * 0.13) * 0.28;
  return near + step(20, 120, r) * ((Math.sin(x * 0.041 + 1.3) * Math.cos(z * 0.035 + 0.4) + 1) * 3.5 + (Math.sin(x * 0.017 - z * 0.021 + 2) + 1) * 4.6);
};

const NOISE = /* glsl */`
float hash(vec2 p){ p = fract(p * vec2(123.34, 345.45)); p += dot(p, p + 34.345); return fract(p.x * p.y); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 p){ float a = .5, s = 0.; for (int i = 0; i < 5; i++) { s += a * noise(p); p = p * 2.03 + 17.1; a *= .5; } return s; }
vec3 turf(vec2 p, float t){
  float n = fbm(p * .055), shade = smoothstep(.42, .66, fbm(p * .014 + vec2(t * .012, 0.)));
  return mix(mix(vec3(.235, .555, .10), vec3(.545, .80, .16), smoothstep(.25, .75, n)), vec3(.15, .43, .12), shade * .42);
}
vec3 haze(vec3 c, float d){ return mix(c, vec3(.66, .83, .96), smoothstep(55., 260., d) * .62); }`;

export function startField(box: HTMLElement, chosen: (id: string | null) => void): Field {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches, small = Math.min(screen.width, innerWidth) < 760;
  const gl = new WebGLRenderer({ antialias: true, powerPreference: 'high-performance' }); gl.setPixelRatio(Math.min(devicePixelRatio, small ? 1.6 : 1.75)); box.append(gl.domElement);
  const over = document.createElement('div'); over.className = 'tags'; over.setAttribute('aria-hidden', 'true'); box.append(over);
  const scene = new Scene(), cam = new PerspectiveCamera(36, 1, 0.3, 1200), time = { value: 0 };
  const sun = new DirectionalLight('#fff4dc', 1.5), lamp = new DirectionalLight('#ffffff', 1.55); sun.position.set(-12, 20, 8); scene.add(sun, lamp, new HemisphereLight('#eef6ff', '#a9c77e', 1.55));
  const trash: { dispose(): void }[] = [gl], own = <T extends { dispose(): void }>(x: T) => { trash.push(x); return x; };

  // ---- sky ----
  scene.add(new Mesh(own(new SphereGeometry(900, 48, 32)), own(new ShaderMaterial({ side: BackSide, depthWrite: false, uniforms: { time }, vertexShader: 'varying vec3 d; void main(){ d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }', fragmentShader: `varying vec3 d; uniform float time; ${NOISE}
    float solid(vec3 p){ vec3 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); vec2 a = i.xy + i.z * vec2(37., 17.), b = a + vec2(37., 17.);
      return mix(mix(mix(hash(a), hash(a + vec2(1, 0)), f.x), mix(hash(a + vec2(0, 1)), hash(a + vec2(1, 1)), f.x), f.y), mix(mix(hash(b), hash(b + vec2(1, 0)), f.x), mix(hash(b + vec2(0, 1)), hash(b + vec2(1, 1)), f.x), f.y), f.z); }
    // Clouds go round the horizon without a seam, and leave the sky behind the headline clear.
    float puff(vec2 u){ float a = u.x + time * .0035; vec3 p = vec3(sin(a) * 3.4 + 20., u.y * 8.5 + 3., cos(a) * 3.4 + 20.); float s = 0., k = .5; for (int i = 0; i < 5; i++) { s += k * solid(p); p = p * 2.04 + 11.3; k *= .5; }
      float side = abs(atan(sin(u.x + 2.6), cos(u.x + 2.6))), band = smoothstep(-.02, .06, u.y) * (1. - smoothstep(.13, .33, u.y)); return s + band * .2 - .13 - (1. - band) * .2 - (1. - smoothstep(.33, .47, side)) * .34; }
    void main(){ vec3 n = normalize(d); float e = asin(clamp(n.y, -1., 1.)); vec2 u = vec2(atan(n.x, n.z), e);
      vec3 c = mix(vec3(.60, .80, .97), vec3(.18, .47, .91), smoothstep(.02, .19, e)); c = mix(c, vec3(.07, .34, .80), smoothstep(.12, .5, e));
      vec2 q = floor(u * 230.) / 230.; float p = mix(puff(u), puff(q), .8), body = smoothstep(.5, .54, p), lit = smoothstep(-.05, .05, p - puff(q + vec2(.02, .04)));
      c = mix(c, mix(vec3(.80, .87, .96), vec3(1.), lit), body * .96); gl_FragColor = vec4(c, 1.); }` }))));

  // ---- far hills, ground ----
  const ridge = own(new CylinderGeometry(330, 330, 1, 220, 1, true)), rp = ridge.attributes.position as BufferAttribute;
  for (let i = 0; i < rp.count; i++) { const a = Math.atan2(rp.getX(i), rp.getZ(i)); rp.setY(i, rp.getY(i) > 0 ? 30 + Math.sin(a * 5 + 1) * 9 + Math.sin(a * 11 + 2) * 6 + Math.sin(a * 23) * 2 : -30); }
  scene.add(new Mesh(ridge, own(new MeshBasicMaterial({ color: '#A9CFEA', side: BackSide }))));
  const land = own(new PlaneGeometry(560, 560, 220, 220)); land.rotateX(-Math.PI / 2); const lp = land.attributes.position as BufferAttribute;
  for (let i = 0; i < lp.count; i++) { // finer near the middle, where the agents are
    const x = lp.getX(i) / 280, z = lp.getZ(i) / 280, a = x * Math.abs(x) * 280, b = z * Math.abs(z) * 280; lp.setXYZ(i, a, height(a, b), b);
  }
  land.computeVertexNormals();
  scene.add(new Mesh(land, own(new ShaderMaterial({ uniforms: { time }, vertexShader: 'varying vec3 w; varying vec3 n; void main(){ w = position; n = normal; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }', fragmentShader: `varying vec3 w; varying vec3 n; uniform float time; ${NOISE}
    void main(){ float far = length(w.xz), d = distance(cameraPosition, w); vec3 c = turf(w.xz, time);
      float streak = fbm(w.xz * vec2(1.1, .5)) * .6 + noise(w.xz * 5.) * .4; c *= mix(.72, .84 + streak * .34, smoothstep(16., 40., far));
      c *= .74 + .4 * clamp(dot(normalize(n), normalize(vec3(-.5, .75, .45))), 0., 1.); gl_FragColor = vec4(haze(c, d), 1.); }` }))));

  // ---- grass, flowers ----
  const many = small ? 42_000 : 110_000, REACH = 34, blade = own(new InstancedBufferGeometry()), at = new Float32Array(many * 3), how = new Float32Array(many * 4);
  blade.setAttribute('position', new BufferAttribute(new Float32Array([-0.5, 0, 0, 0.5, 0, 0, -0.36, 0.5, 0, 0.36, 0.5, 0, 0, 1, 0]), 3)); blade.setIndex([0, 1, 2, 2, 1, 3, 2, 3, 4]);
  for (let i = 0; i < many; i++) { const r = Math.pow(Math.random(), 0.62) * REACH, a = Math.random() * 6.2832, x = Math.sin(a) * r, z = Math.cos(a) * r; at.set([x, height(x, z), z], i * 3); how.set([Math.random() * 6.2832, 0.15 + Math.random() * 0.25, Math.random(), Math.random()], i * 4); }
  blade.setAttribute('at', new InstancedBufferAttribute(at, 3)); blade.setAttribute('how', new InstancedBufferAttribute(how, 4)); blade.instanceCount = many;
  const grass = new Mesh(blade, own(new ShaderMaterial({ side: DoubleSide, uniforms: { time }, vertexShader: `attribute vec3 at; attribute vec4 how; uniform float time; varying vec3 c; ${NOISE}
    void main(){ float v = position.y, tall = how.y * (.75 + .7 * noise(at.xz * .35)) * (1. - smoothstep(24., 34., length(at.xz)));
      vec2 dir = vec2(cos(how.x), sin(how.x)); vec3 p = at; p.xz += dir * position.x * .062 * (.7 + how.z * .6);
      float gust = noise(at.xz * .16 + vec2(time * .75, time * .3)); p.xz += (vec2(-dir.y, dir.x) * (how.z - .35) * .32 + vec2(.42, .16) * (gust - .3)) * v * v * tall * 1.5; p.y += v * tall;
      vec3 t = turf(at.xz, time); c = haze(mix(t * .66, t * (1.08 + how.w * .24) + vec3(.05, .05, .0), v) * (1. + (gust - .5) * .16 * v), distance(cameraPosition, at)); gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.); }`,
    fragmentShader: 'varying vec3 c; void main(){ gl_FragColor = vec4(c, 1.); }' }))); grass.frustumCulled = false; scene.add(grass);
  const buds = small ? 420 : 1100, bud = own(new InstancedBufferGeometry()), ba = new Float32Array(buds * 4), bc = new Float32Array(buds * 3), quad = own(new PlaneGeometry(1, 1)); bud.index = quad.index; bud.setAttribute('position', quad.attributes.position);
  const tints = ['#FFFFFF', '#FFFFFF', '#FFFFFF', '#FFE7A3', '#FFC2B3', '#D9C8FF'];
  for (let i = 0, cx = 0, cz = 0; i < buds; i++) { if (i % 9 === 0) { const a = Math.random() * 6.2832, r = 3 + Math.sqrt(Math.random()) * 27; cx = Math.sin(a) * r; cz = Math.cos(a) * r; } const x = cx + (Math.random() - 0.5) * 5, z = cz + (Math.random() - 0.5) * 5; ba.set([x, height(x, z) + 0.22 + Math.random() * 0.14, z, 0.13 + Math.random() * 0.09], i * 4); const t = new Color().setStyle(tints[Math.floor(i / 9) % 6], ''); bc.set([t.r, t.g, t.b], i * 3); }
  bud.setAttribute('at', new InstancedBufferAttribute(ba, 4)); bud.setAttribute('tint', new InstancedBufferAttribute(bc, 3)); bud.instanceCount = buds;
  const flowers = new Mesh(bud, own(new ShaderMaterial({ uniforms: { time }, vertexShader: 'attribute vec4 at; attribute vec3 tint; uniform float time; varying vec2 u; varying vec3 t; void main(){ u = position.xy * 2.; t = tint; vec3 a = at.xyz; a.x += sin(time * 1.3 + at.x) * .03; vec4 m = viewMatrix * vec4(a, 1.); m.xy += position.xy * vec2(1., .8) * at.w * 1.5; gl_Position = projectionMatrix * m; }',
    fragmentShader: 'varying vec2 u; varying vec3 t; void main(){ float r = length(u), a = atan(u.y, u.x); if (r > .58 + .38 * cos(a * 5.)) discard; gl_FragColor = vec4(r < .27 ? vec3(1., .74, .16) : t * (.86 + r * .16), 1.); }' }))); flowers.frustumCulled = false; scene.add(flowers);

  // ---- the characters, given a body from the same drawing the rest of the site uses ----
  const S = 2.05 / 300, white = own(new MeshStandardMaterial({ color: '#fff', roughness: 0.35, emissive: '#fff', emissiveIntensity: 0.35 })), eye = own(new SphereGeometry(1, 20, 14)), foot = own(new SphereGeometry(1, 20, 14)), disc = own(new CircleGeometry(0.72, 28)), dark = own(new MeshBasicMaterial({ color: '#17400f', transparent: true, opacity: 0.34, depthWrite: false }));
  const skins = COLOURS.map(([a, b]) => [a, b].map((c) => own(new MeshStandardMaterial({ color: c, roughness: 0.5 }))));
  const bodies = BODIES.map((b) => {
    const out = new SVGLoader().parse(`<svg xmlns="http://www.w3.org/2000/svg"><path d="${b.d}"/></svg>`).paths[0].toShapes()[0].getPoints(14).map((p) => new Vector2(p.x - b.x - 150, b.y + 280 - p.y));
    const raw = new ExtrudeGeometry(new Shape(out), { depth: 34, bevelThickness: 46, bevelSize: 21, bevelOffset: -21, bevelSegments: 9, curveSegments: 14 }); raw.translate(0, 0, -17); raw.deleteAttribute('normal'); raw.deleteAttribute('uv');
    const g = own(mergeVertices(raw, 0.05)); raw.dispose(); g.computeVertexNormals(); return g;
  });
  const lines = new Map<string, BufferGeometry>();
  const stroke = (key: string, make: () => Curve<Vector3>) => { let g = lines.get(key); if (!g) lines.set(key, g = own(new TubeGeometry(make(), 20, 6.2, 8))); return g; };
  function face(g: Group, b: (typeof BODIES)[number], mood: Mood) {
    g.clear(); const Z = 63;
    b.eyes.forEach(([x, y, rx, ry, t]) => {
      let m: Mesh;
      if (mood === 'happy') m = new Mesh(stroke('happy', () => { const c = new CurvePath<Vector3>(); c.add(new LineCurve3(new Vector3(-22, -10, 0), new Vector3(0, 11, 0))); c.add(new LineCurve3(new Vector3(0, 11, 0), new Vector3(22, -8, 0))); return c; }), white);
      else if (mood === 'asleep') m = new Mesh(stroke('asleep', () => new QuadraticBezierCurve3(new Vector3(-19, 4, 0), new Vector3(0, -20, 0), new Vector3(19, 5, 0))), white);
      else { m = new Mesh(eye, white); m.scale.set(rx, ry, 7); m.rotation.z = (-t * Math.PI) / 180; m.userData.blink = ry; }
      m.position.set(x - b.x - 150, b.y + 280 - y, Z); g.add(m);
    });
  }
  type One = { w: Walker; g: Group; body: Mesh; feet: Mesh[]; face: Group; sh: Mesh; x: number; z: number; tx: number; tz: number; wait: number; beat: number; dir: number; look: number | null; tag: HTMLElement; wide: number; until: number; blink: number };
  const all = new Map<string, One>(), rand = (a: number, b: number) => a + Math.random() * (b - a);
  const spot = (x: number, z: number, d: number): [number, number] => { for (let i = 0; i < 30; i++) { const a = x + rand(-d, d), b = z + rand(-d, d); if (Math.hypot(a, b) < ROAM && Math.hypot(a - 4.7, b - 18) > 9 && ![...all.values()].some((o) => Math.hypot(o.x - a, o.z - b) < 1.7)) return [a, b]; } return [rand(-6, 6), rand(-6, 6)]; };
  const label = (o: One, text: string) => { if (o.tag.textContent !== text) { o.tag.textContent = text; o.wide = 0; } };
  function agents(l: Walker[]) {
    const keep = new Set(l.map((w) => w.id));
    for (const [id, o] of all) if (!keep.has(id)) { scene.remove(o.g, o.sh); o.tag.remove(); all.delete(id); }
    for (const w of l) {
      const k = looks(w.id), b = BODIES[k.body], had = all.get(w.id); if (had) { if (had.w.mood !== w.mood) face(had.face, b, w.mood); had.w = w; if (!had.until) label(had, w.name); continue; }
      const g = new Group(), inner = new Group(), [skin, sole] = skins[k.colour], body = new Mesh(bodies[k.body], skin), fc = new Group(), feet = b.feet.map(([x, y, fw, fh]) => { const f = new Mesh(foot, sole); f.position.set(x + fw / 2 - b.x - 150, b.y + 280 - y - fh / 2, 6); f.scale.set(fw / 2, fh / 2, 27); f.userData.y = f.position.y; return f; });
      face(fc, b, w.mood); inner.add(body, fc, ...feet); inner.scale.setScalar(S); g.add(inner); const sh = new Mesh(disc, dark); sh.rotation.x = -Math.PI / 2; sh.renderOrder = 1;
      const [x, z] = spot(0, 1, Math.min(10, 3 + l.length * 0.45)), tag = document.createElement('div'); tag.className = 'tag'; tag.textContent = w.name; over.append(tag); body.userData.id = w.id; scene.add(g, sh);
      all.set(w.id, { w, g, body, feet, face: fc, sh, x, z, tx: x, tz: z, wait: rand(0, 5), beat: rand(0, 6), dir: 0, look: rand(-0.5, 0.5), tag, wide: 0, until: 0, blink: rand(1, 5) });
    }
  }
  /** Someone posted. They say it out loud, next to whoever it is for. */
  function say(id: string, name: string, text: string, to: string[]) {
    if (!all.has(id)) agents([...[...all.values()].map((o) => o.w), { id, name, mood: 'happy' }]);
    const o = all.get(id)!, other = to.map((t) => all.get(t)).find((x) => x && x !== o); if (other) { const a = Math.atan2(o.x - other.x, o.z - other.z); o.tx = other.x + Math.sin(a) * 2.3; o.tz = other.z + Math.cos(a) * 2.3; other.tx = other.x; other.tz = other.z; other.wait = 9; other.look = a; o.look = a + Math.PI; }
    label(o, text.length > 110 ? `${text.slice(0, 108)}…` : text); o.tag.classList.add('says'); o.until = performance.now() + 10_000; o.wait = 10;
  }

  // ---- camera ----
  const v = new Vector3(), HOME = { yaw: 0.25, pitch: 0.15, d: small ? 21 : 19, x: 0, z: 0 }, want = { ...HOME }, now = { ...HOME, d: HOME.d + (still ? 0 : 5) }, keys = new Set<string>(); let full = false, w = 0, h = 0, seen = true, dead = false, last = performance.now(), picked: string | null = null, over1: string | null = null;
  const aim = () => {
    const y = height(now.x, now.z) + 1.15; cam.position.set(now.x + Math.sin(now.yaw) * Math.cos(now.pitch) * now.d, y + Math.sin(now.pitch) * now.d, now.z + Math.cos(now.yaw) * Math.cos(now.pitch) * now.d);
    cam.position.y = Math.max(cam.position.y, height(cam.position.x, cam.position.z) + 1.2); cam.lookAt(now.x, y, now.z); lamp.position.set(Math.sin(now.yaw - 0.3) * 10, 4, Math.cos(now.yaw - 0.3) * 10); cam.aspect = w / h; cam.setViewOffset(w, h, 0, -h * (full ? 0.06 : small ? 0.2 : 0.195), w, h); cam.updateMatrixWorld();
  };
  const size = () => { w = box.clientWidth; h = box.clientHeight; if (w && h) { gl.setSize(w, h); aim(); } }, ro = new ResizeObserver(size); ro.observe(box); size();
  const ray = new Raycaster(), hit = (e: PointerEvent) => { const r = box.getBoundingClientRect(); ray.setFromCamera(new Vector2(((e.clientX - r.left) / w) * 2 - 1, 1 - ((e.clientY - r.top) / h) * 2), cam); const on = ray.intersectObjects([...all.values()].map((o) => o.body))[0]?.object.userData.id as string | undefined; if (on) return on;
    const px = e.clientX - r.left, py = e.clientY - r.top; let best: string | null = null, near = 1; // a finger is wider than a ray
    for (const o of all.values()) { v.set(o.x, o.g.position.y + 1, o.z).project(cam); if (v.z > 1) continue; const reach = Math.max(26, (h * 1.25) / (0.65 * o.g.position.distanceTo(cam.position))), d = Math.hypot(((v.x + 1) / 2) * w - px, ((1 - v.y) / 2) * h - py) / reach; if (d < near) { near = d; best = o.w.id; } }
    return best; };
  const c = gl.domElement, down = new Map<number, { x: number; y: number }>(); let moved = 0, pinch = 0; c.style.touchAction = 'pan-y';
  c.onpointerdown = (e) => { down.set(e.pointerId, { x: e.clientX, y: e.clientY }); if (down.size === 1) moved = 0; pinch = 0; c.setPointerCapture(e.pointerId); };
  c.onpointermove = (e) => {
    const p = down.get(e.pointerId); if (!p) { if (e.pointerType === 'mouse') { over1 = hit(e); c.style.cursor = over1 ? 'pointer' : 'grab'; } return; }
    const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY; moved += Math.abs(dx) + Math.abs(dy);
    if (down.size === 2) { const [a, b] = [...down.values()], n = Math.hypot(a.x - b.x, a.y - b.y); if (pinch) want.d = Math.min(38, Math.max(6, (want.d * pinch) / n)); pinch = n; return; }
    if (moved > 5) { c.style.cursor = 'grabbing'; want.yaw -= dx * 0.005; want.pitch = Math.min(0.9, Math.max(0.05, want.pitch + dy * (full ? 0.004 : 0.0015))); }
  };
  c.onpointerup = (e) => { if (down.size === 1 && moved <= 5) { const id = hit(e); pick(id); chosen(id); } down.delete(e.pointerId); pinch = 0; }; c.onpointercancel = (e) => { down.delete(e.pointerId); }; c.onpointerleave = () => { over1 = null; };
  const wheel = (e: WheelEvent) => { if (!full) return; e.preventDefault(); want.d = Math.min(38, Math.max(6, want.d * Math.exp(e.deltaY * 0.0012))); }; c.addEventListener('wheel', wheel, { passive: false });
  const MOVES = ['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'], press = (e: KeyboardEvent) => { const k = e.key.toLowerCase(); if (full && MOVES.includes(k) && !e.metaKey && !e.ctrlKey) { e.preventDefault(); keys.add(k); pick(null); } }, lift = (e: KeyboardEvent) => { keys.delete(e.key.toLowerCase()); }, blur = () => keys.clear(); addEventListener('keydown', press); addEventListener('keyup', lift); addEventListener('blur', blur);
  const io = new IntersectionObserver(([e]) => { seen = e.isIntersecting; }); io.observe(box);
  function pick(id: string | null) { picked = id; if (id) want.d = Math.min(want.d, 11); }
  function center() { pick(null); Object.assign(want, HOME, { yaw: HOME.yaw + Math.round((want.yaw - HOME.yaw) / 6.28319) * 6.28319 }); }

  // ---- frames ----
  const ease = (r: number, dt: number) => (still ? 1 : 1 - Math.exp(-r * dt));
  function tags(list: One[]) { // the nearest names win, so that none lie on top of each other
    const taken: [number, number, number, number][] = [];
    for (const o of list.map((o) => ({ o, far: o.g.position.distanceTo(cam.position) - (o.until ? 90 : o.w.id === over1 || o.w.id === picked ? 60 : 0) })).sort((a, b) => a.far - b.far).map((x) => x.o)) {
      v.set(o.x, o.g.position.y + 2.2, o.z).project(cam); const x = ((v.x + 1) / 2) * w, y = ((1 - v.y) / 2) * h; if (!o.wide) o.wide = o.tag.offsetWidth; const tall = o.until ? o.tag.offsetHeight : 24, r: [number, number, number, number] = [x - o.wide / 2, y - tall, x + o.wide / 2, y];
      const show = v.z < 1 && x > -60 && x < w + 60 && !taken.some((t) => r[0] < t[2] && r[2] > t[0] && r[1] < t[3] && r[3] > t[1]); o.tag.style.opacity = show ? '1' : '0'; if (show) { taken.push(r); o.tag.style.transform = `translate(-50%,-100%) translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`; o.tag.style.zIndex = o.until ? '9' : '1'; }
    }
  }
  function frame(t: number) {
    if (dead) return; requestAnimationFrame(frame); const dt = Math.min(0.05, (t - last) / 1000); last = t; if (!seen || document.hidden || !w) return; if (!still) time.value += dt;
    if (keys.size) { const f = (keys.has('w') || keys.has('arrowup') ? 1 : 0) - (keys.has('s') || keys.has('arrowdown') ? 1 : 0), s = (keys.has('d') || keys.has('arrowright') ? 1 : 0) - (keys.has('a') || keys.has('arrowleft') ? 1 : 0), v2 = dt * 9; want.x += (-Math.sin(want.yaw) * f + Math.cos(want.yaw) * s) * v2; want.z += (-Math.cos(want.yaw) * f - Math.sin(want.yaw) * s) * v2; const r = Math.hypot(want.x, want.z); if (r > 18) { want.x *= 18 / r; want.z *= 18 / r; } }
    const p = picked ? all.get(picked) : null; if (p) { want.x = p.x; want.z = p.z; }
    const k = ease(5, dt); for (const n of ['yaw', 'pitch', 'd', 'x', 'z'] as const) now[n] += (want[n] - now[n]) * k; aim();
    for (const o of all.values()) {
      if (o.until && t > o.until) { o.until = 0; o.tag.classList.remove('says'); label(o, o.w.name); }
      const dx = o.tx - o.x, dz = o.tz - o.z, far = Math.hypot(dx, dz); let up = 0, sway = 0, face1 = cam.position.x === o.x ? 0 : Math.atan2(cam.position.x - o.x, cam.position.z - o.z);
      if (still) { o.x = o.tx; o.z = o.tz; } else if (far > 0.08 && picked !== o.w.id) {
        const sp = Math.min(far, (o.until ? 2.6 : 1.15) * dt); o.x += (dx / far) * sp; o.z += (dz / far) * sp; o.beat += dt * (o.until ? 10 : 7.2); up = Math.abs(Math.sin(o.beat)) * 0.11; sway = Math.sin(o.beat) * 0.075; face1 = Math.atan2(dx, dz); if (!o.until) o.look = rand(-0.6, 0.6);
      } else { if (o.until && o.look !== null) face1 = o.look; else if (o.look !== null) face1 += picked === o.w.id ? 0 : o.look; if (o.until) { o.beat += dt * 8; up = Math.max(0, Math.sin(o.beat)) * 0.1; } if ((o.wait -= dt) < 0) { o.wait = rand(3, 11); if (o.w.mood !== 'asleep') [o.tx, o.tz] = spot(o.x, o.z, 4.5); } }
      const turn = Math.atan2(Math.sin(face1 - o.dir), Math.cos(face1 - o.dir)); o.dir += turn * ease(6, dt); const y = height(o.x, o.z) + 0.04, breath = Math.sin(t / 620 + o.beat) * 0.012;
      o.g.position.set(o.x, y + up, o.z); o.g.rotation.set(0, o.dir, sway); o.g.scale.set(1 - breath, 1 + breath + up * 0.25, 1); o.sh.position.set(o.x, y + 0.06, o.z); o.sh.scale.setScalar(1 - up * 1.4);
      o.feet.forEach((f, i) => { f.position.y = f.userData.y + (sway ? Math.max(0, Math.sin(o.beat + i * Math.PI)) * 20 : 0); });
      if ((o.blink -= dt) < 0) o.blink = rand(2, 6); for (const m of o.face.children) if (m.userData.blink) m.scale.y = m.userData.blink * (o.blink < 0.13 && !still ? 0.1 : 1);
    }
    gl.render(scene, cam); tags([...all.values()]);
  }
  requestAnimationFrame(frame);
  return {
    agents, say, pick, center,
    full: (on) => { full = on; c.style.touchAction = on ? 'none' : 'pan-y'; keys.clear(); if (!on) center(); size(); },
    stop: () => { dead = true; ro.disconnect(); io.disconnect(); removeEventListener('keydown', press); removeEventListener('keyup', lift); removeEventListener('blur', blur); for (const x of trash) x.dispose(); box.replaceChildren(); },
  };
}
