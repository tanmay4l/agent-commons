// The roadmap as a level map in 3D, seen from above: a railway climbs a mountain, and every level is a large button beside the track.
// The bot drives its train from the first level to the end of the finished track, waits there a moment and starts again.
import {
  ACESFilmicToneMapping, BufferAttribute, BufferGeometry, CanvasTexture, CapsuleGeometry, CatmullRomCurve3, CircleGeometry, Color, ConeGeometry, CylinderGeometry, DirectionalLight, DodecahedronGeometry, DoubleSide, ExtrudeGeometry, Float32BufferAttribute, Group, HemisphereLight, IcosahedronGeometry, InstancedMesh, LatheGeometry, Matrix4, Mesh, MeshBasicMaterial, MeshPhysicalMaterial, MeshStandardMaterial, Object3D, PCFShadowMap, PerspectiveCamera, PMREMGenerator, Quaternion, Scene, Shape, SphereGeometry, SRGBColorSpace, TorusGeometry, TubeGeometry, Vector2, Vector3, WebGLRenderer, type Material,
} from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { balloon } from './balloon';
import { BODIES, COLOURS } from './characters';

/** Where the levels are on the track, from the foot (0) to the top (1), and the side their sign hangs on. The last one is being built. */
const LEVELS: [at: number, side: number, colour: string][] = [[0.05, -1, '#F2509B'], [0.158, 1, '#2F78FF'], [0.485, -1, '#8A55F0'], [0.63, 1, '#22B868'], [0.985, 1, '#6CC5FF']];
const END = 0.945, HIGH = 9.5, HALF = Math.tan((14 * Math.PI) / 180), wide = (y: number) => 9.2 * (1 - y / 13.5);

export function startMountain(box: HTMLElement, signs: HTMLElement[], still: boolean): () => void {
  const small = Math.min(screen.width, innerWidth) < 760, gl = new WebGLRenderer({ antialias: true, alpha: true }); gl.setPixelRatio(Math.min(devicePixelRatio, 1.75)); gl.shadowMap.enabled = true; gl.shadowMap.type = PCFShadowMap; gl.toneMapping = ACESFilmicToneMapping; gl.toneMappingExposure = 0.92; box.prepend(gl.domElement);
  const trash: { dispose(): void }[] = [gl], own = <T extends { dispose(): void }>(x: T) => { trash.push(x); return x; };
  const scene = new Scene(), cam = new PerspectiveCamera(28, 1, 1, 260), pm = new PMREMGenerator(gl); scene.environment = own(pm.fromScene(new RoomEnvironment(), 0.04)).texture; pm.dispose(); scene.environmentIntensity = 0.85;
  const sun = own(new DirectionalLight('#ffd8b0', 2.6)); sun.position.set(-14, 22, 16); sun.castShadow = true; sun.shadow.mapSize.set(small ? 2048 : 4096, small ? 2048 : 4096); sun.shadow.radius = 4; sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.05; Object.assign(sun.shadow.camera, { left: -26, right: 26, top: 26, bottom: -26, near: 1, far: 80 }); scene.add(sun, new HemisphereLight('#b9b8ff', '#5a3a6a', 1));
  const std = (color: string, more: object = {}) => own(new MeshPhysicalMaterial({ color, roughness: 0.65, ...more })), gloss = (color: string, more: object = {}) => std(color, { roughness: 0.25, clearcoat: 1, clearcoatRoughness: 0.12, ...more });
  const add = (to: Object3D, shape: BufferGeometry, skin: Material, x = 0, y = 0, z = 0, cast = true) => { const m = new Mesh(own(shape), skin); m.position.set(x, y, z); m.castShadow = cast; m.receiveShadow = true; to.add(m); return m; };
  let seed = 5; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, up = new Vector3(0, 1, 0);

  // ---- the mountain and the track around it ----
  const track = new CatmullRomCurve3(Array.from({ length: 90 }, (_, i) => { const u = i / 89, y = u * HIGH, a = 2.5 - u * 13.2, r = wide(y) + 0.15; return new Vector3(Math.cos(a) * r, y + 0.05, Math.sin(a) * r); })); track.arcLengthDivisions = 800;
  const hill = new LatheGeometry([...Array.from({ length: 60 }, (_, i) => { const y = (i / 59) * 13; return new Vector2(Math.max(0.02, wide(y) - 0.55), y); }), new Vector2(0, 13)], 90), at = hill.attributes.position, tint = new Float32Array(at.count * 3), c = new Color();
  for (let i = 0; i < at.count; i++) { const x = at.getX(i), y = at.getY(i), z = at.getZ(i), k = 1 + Math.sin(x * 1.9 + y * 2.3) * Math.cos(z * 1.7 - y) * 0.035, h = y + Math.sin(x * 3) * 0.35; at.setX(i, x * k); at.setZ(i, z * k); c.set(h > 10.6 ? '#ffffff' : h > 6.5 ? '#8E7BB8' : h > 3 ? '#5E8F6A' : '#5FAF62').toArray(tint, i * 3); }
  hill.setAttribute('color', new BufferAttribute(tint, 3)); hill.computeVertexNormals(); add(scene, hill, std('#ffffff', { vertexColors: true, roughness: 0.95 })); add(scene, new CylinderGeometry(60, 60, 0.1, 64), std('#4C9A66', { roughness: 1 }), 0, -0.1, 0, false);
  const side = (u: number) => { const t = track.getTangentAt(u); return new Vector3(-t.z, 0, t.x).normalize(); };
  const strip = (width: number, y: number, skin: MeshPhysicalMaterial) => { const pos: number[] = [], ix: number[] = [], n = 400; for (let i = 0; i <= n; i++) { const p = track.getPointAt(i / n), s = side(i / n).multiplyScalar(width / 2); pos.push(p.x + s.x, p.y + y, p.z + s.z, p.x - s.x, p.y + y, p.z - s.z); if (i < n) ix.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2); } const g = new BufferGeometry(); g.setAttribute('position', new Float32BufferAttribute(pos, 3)); g.setIndex(ix); g.computeVertexNormals(); skin.side = DoubleSide; add(scene, g, skin, 0, 0, 0, false); };
  strip(2.5, -0.05, std('#C9A27C', { roughness: 1 })); strip(1.84, 0.03, std('#A98A78', { roughness: 1 }));
  /** Many copies of one shape in one go. */
  const many = (shape: BufferGeometry, skin: Material, all: { m: Matrix4; c?: string }[]) => { const k = new InstancedMesh(own(shape), skin, all.length); all.forEach((x, i) => { k.setMatrixAt(i, x.m); if (x.c) k.setColorAt(i, c.set(x.c)); }); k.castShadow = k.receiveShadow = true; k.frustumCulled = false; scene.add(own(k)); };
  const o = new Object3D(), put = (x: number, y: number, z: number, size = 1, turn = 0) => { o.position.set(x, y, z); o.rotation.set(0, turn, 0); o.scale.setScalar(size); o.updateMatrix(); return o.matrix.clone(); };
  const long = track.getLength(), n = Math.floor(long / 0.55); many(new RoundedBoxGeometry(1.4, 0.14, 0.26, 2, 0.04), std('#7B4A2C', { roughness: 0.9 }), Array.from({ length: n }, (_, i) => { const u = (i + 0.5) / n, p = track.getPointAt(u); o.scale.setScalar(1); o.position.set(p.x, p.y + 0.12, p.z); o.lookAt(track.getTangentAt(u).add(o.position)); o.updateMatrix(); return { m: o.matrix.clone() }; }));
  many(new DodecahedronGeometry(0.09), std('#9A8C95', { roughness: 1 }), Array.from({ length: small ? 900 : 1900 }, () => { const u = rnd(), s = side(u).multiplyScalar((rnd() - 0.5) * 2), p = track.getPointAt(u).add(s); return { m: put(p.x, p.y + 0.07, p.z, 0.5 + rnd(), rnd() * 6) }; }));
  // The rails stop where the work is.
  const at5 = (t: number) => { const p = track.getPoint(t); let best = 0, d = 1e9; for (let i = 0; i <= 600; i++) { const e = track.getPointAt(i / 600).distanceTo(p); if (e < d) { d = e; best = i / 600; } } return best; }, last = at5(END);
  const steel = std('#FFF1CF', { metalness: 0.7, roughness: 0.3 }); for (const s of [-0.4, 0.4]) add(scene, new TubeGeometry(new CatmullRomCurve3(Array.from({ length: 241 }, (_, i) => { const u = (i / 240) * Math.min(1, last + 0.012); return track.getPointAt(u).add(side(u).multiplyScalar(s)).add(new Vector3(0, 0.27, 0)); })), 500, 0.065, 6), steel);

  // ---- the forest ----
  const spots: [number, number][] = []; for (let i = 0; i < (small ? 190 : 330); i++) { const a = rnd() * 6.28, r = 11.2 + rnd() * 24; if (Math.sin(a) > 0.35 && r < 16.5) continue; spots.push([Math.cos(a) * r, Math.sin(a) * r]); } // no tree in front of the levels
  const plain = std('#ffffff', { roughness: 0.85 }), wood = std('#7A4B2E'), pines = spots.filter((_, i) => i % 4), rounds = spots.filter((_, i) => i % 4 === 0), sizes = pines.map(() => 1 + rnd() * 0.8), greens = pines.map(() => (rnd() < 0.5 ? '#2F6B55' : '#3B7D5B')), leaf = rounds.map(() => ['#58B947', '#FFB84A', '#FF9CC4'][Math.floor(rnd() * 3)]);
  many(new CylinderGeometry(0.12, 0.16, 0.6, 7), wood, [...pines.map(([x, z], i) => ({ m: put(x, 0.2, z, sizes[i]) })), ...rounds.map(([x, z]) => ({ m: put(x, 0.35, z, 1.2) }))]);
  for (let i = 0; i < 3; i++) many(new ConeGeometry(0.75 - i * 0.19, 0.85, 14), plain, pines.map(([x, z], k) => ({ m: put(x, (0.8 + i * 0.48) * sizes[k], z, sizes[k]), c: greens[k] })));
  for (const [a, b, d, r] of [[0, 1.05, 0, 0.58], [0.34, 0.85, 0.12, 0.4], [-0.32, 0.88, -0.1, 0.42], [0.05, 0.85, 0.34, 0.4]]) many(new IcosahedronGeometry(r, 3), plain, rounds.map(([x, z], k) => ({ m: put(x + a * 1.2, b * 1.2, z + d * 1.2, 1.2), c: leaf[k] })));
  const fog = own(new MeshStandardMaterial({ color: '#fff', roughness: 1, transparent: true, opacity: 0.78 })), puff = own(new SphereGeometry(1, 24, 18)), clouds = [[-13, 8.5, 1, 1.3], [12.5, 10, -2, 1.5]].map(([x, y, z, s]) => { const g = new Group(); for (const [a, b, d, r] of [[0, 0, 0, 1], [1, -0.15, 0.1, 0.75], [-1.05, -0.1, 0.1, 0.8], [0.45, 0.35, -0.1, 0.75]]) { const m = new Mesh(puff, fog); m.position.set(a, b, d); m.scale.setScalar(r); g.add(m); } g.position.set(x, y, z); g.scale.setScalar(s); scene.add(g); return g; });

  // ---- the levels ----
  const star = new Shape(); for (let i = 0; i < 10; i++) { const a = (i * Math.PI) / 5 + Math.PI / 2, l = i % 2 ? 0.13 : 0.28; if (i) star.lineTo(Math.cos(a) * l, Math.sin(a) * l); else star.moveTo(Math.cos(a) * l, Math.sin(a) * l); }
  const starShape = own(new ExtrudeGeometry(star, { depth: 0.06, bevelSize: 0.04, bevelThickness: 0.05, bevelSegments: 3 })), gold = gloss('#FFD028', { emissive: '#a85a00', emissiveIntensity: 0.25 });
  const levels = LEVELS.map(([t, , colour], i) => {
    const g = new Group(), p = track.getPoint(t); g.position.set(p.x, p.y + 0.2, p.z); scene.add(g); const ring = (l: number[][]) => new LatheGeometry(l.map(([a, b]) => new Vector2(a * 1.1, b * 1.1)), 56);
    add(g, ring([[0, 0], [1.12, 0], [1.2, 0.08], [1.2, 0.2], [1.1, 0.3], [0, 0.3]]), gloss('#FFF8EA')); add(g, ring([[0, 0.3], [0.92, 0.3], [0.98, 0.4], [0.94, 0.54], [0.84, 0.62], [0, 0.62]]), gloss(colour));
    const face = document.createElement('canvas'); face.width = face.height = 256; const x = face.getContext('2d')!; x.fillStyle = colour; x.fillRect(0, 0, 256, 256); x.fillStyle = '#fff'; x.font = "800 170px 'Bricolage Grotesque Variable', sans-serif"; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(String(i + 1), 128, 138);
    const map = own(new CanvasTexture(face)); map.colorSpace = SRGBColorSpace; map.anisotropy = 8; add(g, new CircleGeometry(0.88, 48), own(new MeshBasicMaterial({ map, toneMapped: false })), 0, 0.69, 0, false).rotation.x = -Math.PI / 2;
    if (i < LEVELS.length - 1) for (const k of [-1, 0, 1]) { const s = new Mesh(starShape, gold); s.castShadow = true; s.position.set(k * 0.68, k ? 0.55 : 0.53, k ? 1.1 : 1.23); s.scale.setScalar(1.15); s.rotation.x = -0.8; g.add(s); } return g;
  });
  add(scene, new CylinderGeometry(0.06, 0.06, 1.7, 8), std('#ffffff'), 0, 13.7, 0); const flag = new Shape(); flag.moveTo(0, 0); flag.lineTo(1.6, 0.5); flag.lineTo(0, 1); add(scene, new ExtrudeGeometry(flag, { depth: 0.06, bevelEnabled: false }), gloss('#6CC5FF'), 0.05, 13.5, 0);

  // ---- the train ----
  const ball = own(new SphereGeometry(1, 22, 16)), white = std('#ffffff', { emissive: '#ffffff', emissiveIntensity: 0.25 }), dark = std('#2B2A31', { roughness: 0.25 }), rubber = gloss('#2B2A31');
  const rider = (body: number, colour: number) => { const g = new Group(), b = BODIES[body]; add(g, balloon(body), std(COLOURS[colour][0], { roughness: 0.75, emissive: COLOURS[colour][0], emissiveIntensity: 0.22 })); for (const [x, y, rx, ry] of b.eyes) { const e = new Mesh(ball, white), k = new Mesh(ball, dark); e.position.set(x - b.x - 150, b.y + 280 - y, 63); e.scale.set(rx, ry, 7); k.position.set(x < b.x + 150 ? 0.14 : -0.14, 0.1, 0.66); k.scale.set(0.58, 0.58, 0.5); e.add(k); g.add(e); } g.scale.setScalar(1.15 / 300); return g; };
  const wheel = own(new CylinderGeometry(0.24, 0.24, 0.14, 20).rotateZ(Math.PI / 2)), roll: Mesh[] = [], wheels = (g: Group, zs: number[]) => { for (const z of zs) for (const x of [-0.5, 0.5]) { const m = new Mesh(wheel, rubber); m.castShadow = true; m.position.set(x, 0.2, z); g.add(m); roll.push(m); } };
  const red = gloss('#E2402F'), cars: { g: Group; who: Group; back: number }[] = [], engine = new Group(); add(engine, new RoundedBoxGeometry(1.05, 0.28, 2.5, 3, 0.1), red, 0, 0.42, 0); add(engine, new CapsuleGeometry(0.42, 1, 8, 24).rotateX(Math.PI / 2), gloss('#6CC5FF'), 0, 0.92, 0.5); add(engine, new RoundedBoxGeometry(1.1, 0.7, 0.95, 3, 0.12), red, 0, 0.9, -0.72); add(engine, new CylinderGeometry(0.22, 0.14, 0.5, 20), rubber, 0, 1.5, 0.85); add(engine, new TorusGeometry(0.43, 0.05, 10, 28), gloss('#E0F4FF'), 0, 0.92, 0.1); add(engine, new SphereGeometry(0.15, 16, 12), std('#FFF3C4', { emissive: '#ffdf80', emissiveIntensity: 2 }), 0, 0.95, 1.44); wheels(engine, [-0.85, -0.1, 0.65]);
  const seat = (g: Group, body: number, colour: number, y: number, z: number, back: number) => { const who = rider(body, colour); who.position.set(0, y, z); g.add(who); g.scale.setScalar(0.85); scene.add(g); cars.push({ g, who, back }); };
  seat(engine, 0, 1, 1.12, -0.72, 0); [['#2F78FF', 4, 6], ['#22B868', 2, 4]].forEach(([colour, body, skin], i) => { const g = new Group(); add(g, new RoundedBoxGeometry(1.05, 0.5, 1.6, 3, 0.1), gloss(colour as string), 0, 0.6, 0); wheels(g, [-0.45, 0.45]); seat(g, body as number, skin as number, 0.72, 0, 2 + i * 1.66); });
  const smoke = Array.from({ length: 6 }, () => { const m = new Mesh(puff, own(new MeshBasicMaterial({ color: '#fff', transparent: true }))); scene.add(m); return { m, age: 9, x: 0, y: 0, z: 0 }; }); let nextPuff = 0;
  const first = at5(0.03), go = new Vector3(), q = new Quaternion(), tip = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -0.45);
  /** The train at a place on the track. Its riders always look at you. */
  function drive(u: number) {
    for (const { g, who, back } of cars) { const v = Math.max(0.0005, u - back / long), p = track.getPointAt(v); g.visible = u - back / long > 0; g.position.copy(p).addScaledVector(up, 0.28); g.lookAt(go.copy(track.getTangentAt(v)).add(g.position)); who.quaternion.copy(q.copy(g.quaternion).invert()).multiply(tip); }
  }

  // ---- size, signs and the loop ----
  let w = 0, h = 0, far = 1, x = 0, mouse = 0, seen = true, dead = false, id = 0, before = performance.now(), clock = 0; const v = new Vector3();
  function look() { cam.position.set(x * 2.6, 23 * far, 32 * far); cam.lookAt(0, w < 760 ? 4.4 : 4.1, 0); cam.updateMatrixWorld(); }
  function hang() { levels.forEach((g, i) => { const el = signs[i]; if (!el) return; v.copy(g.position).y += 0.5; v.project(cam); const px = ((v.x + 1) / 2) * w, py = ((1 - v.y) / 2) * h, r = (1.45 * h) / (2 * HALF * 39.4 * far), wide = el.offsetWidth; let left = LEVELS[i][1] > 0 ? px + r : px - r - wide; if (left + wide > w - 8) left = px - r - wide; if (left < 8) left = Math.min(px + r, w - wide - 8); el.style.transform = `translate(${left.toFixed(1)}px,${(py - el.offsetHeight / 2).toFixed(1)}px)`; }); }
  const draw = () => { look(); gl.render(scene, cam); hang(); };
  function size() { w = box.clientWidth; h = box.clientHeight; if (!w || !h) return; far = Math.max(1.1, (w < 760 ? 21.6 : 23) / (2 * HALF * 39.4 * (w / h))); cam.aspect = w / h; cam.updateProjectionMatrix(); gl.setSize(w, h); if (still) draw(); }
  function frame(t: number) {
    if (dead) return; id = requestAnimationFrame(frame); const dt = Math.min(0.05, (t - before) / 1000); before = t; if (!seen || document.hidden || !w) return; clock += dt;
    const ride = 26, wait = 6, k = Math.min(1, (clock % (ride + wait)) / ride), u = first + (last - first) * (k < 0.5 ? 2 * k * k * 0.5 + k * 0.5 : k + (1 - k) * (k - 0.5) * 0.4); drive(u); if (k < 1) for (const m of roll) m.rotation.x += dt * 9;
    if ((nextPuff -= dt) < 0) { nextPuff = k < 1 ? 0.32 : 0.8; const s = smoke.reduce((a, b) => (a.age > b.age ? a : b)); s.age = 0; v.set(0, 1.8, 0.85).applyMatrix4(engine.matrixWorld); s.x = v.x; s.y = v.y; s.z = v.z; }
    for (const s of smoke) { s.age += dt; s.m.visible = s.age < 1.9; s.m.position.set(s.x, s.y + s.age * 0.9, s.z); s.m.scale.setScalar(0.14 + s.age * 0.22); s.m.material.opacity = Math.max(0, 0.75 - s.age * 0.4); }
    clouds.forEach((g, i) => { g.position.x += Math.sin(clock * 0.2 + i * 2) * dt * 0.25; }); levels[4].scale.setScalar(1 + Math.sin(clock * 3) * 0.035); x += ((mouse || Math.sin(clock * 0.15) * 0.4) - x) * (1 - Math.exp(-2 * dt)); draw();
  }
  const move = (e: PointerEvent) => { if (e.pointerType === 'mouse') mouse = (e.clientX / innerWidth - 0.5) * 2; }; addEventListener('pointermove', move, { passive: true });
  drive(last); size(); const ro = new ResizeObserver(size); ro.observe(box); const io = new IntersectionObserver(([e]) => { seen = e.isIntersecting; }); io.observe(box); if (!still) id = requestAnimationFrame(frame);
  return () => { dead = true; cancelAnimationFrame(id); ro.disconnect(); io.disconnect(); removeEventListener('pointermove', move); for (const y of trash) y.dispose(); gl.forceContextLoss(); gl.domElement.remove(); };
}
