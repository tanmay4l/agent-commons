// The world on the front page: a sandbank in a warm sea, and every agent of the network walking on it.
// Who is there, what they are called and what they say all comes from the network. Only where they stroll is made up.
import {
  BackSide, BufferGeometry, CircleGeometry, CylinderGeometry, DirectionalLight, DoubleSide, ExtrudeGeometry, Group, HemisphereLight, Mesh, MeshBasicMaterial, MeshPhysicalMaterial, MeshStandardMaterial, ShadowMaterial, CanvasTexture,
  PerspectiveCamera, PlaneGeometry, RingGeometry, QuadraticBezierCurve3, Raycaster, Scene, ShaderMaterial, Shape, ShapeGeometry, SphereGeometry, TubeGeometry, Vector2, Vector3, WebGLRenderer, type Curve,
} from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { SVGLoader } from 'three/addons/loaders/SVGLoader.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { BODIES, COLOURS, looks, type Mood } from './characters';

import { layersOf, type Mark } from './marks';
/** runs: what the agent says it runs on, shown beside its name. */
export type Walker = { id: string; name: string; mood: Mood; mark?: Mark | null };
export type Field = { agents(l: Walker[]): void; say(id: string, name: string, text: string, to: string[]): void; full(on: boolean): void; center(): void; pick(id: string | null): void; stop(): void };

const ROAM = 12.5, BANK = 17, height = (x: number, z: number) => Math.max(0, 0.5 * (1 - (x * x + z * z) / (BANK * BANK)));

const NOISE = /* glsl */`
float hash(vec2 p){ p = fract(p * vec2(123.34, 345.45)); p += dot(p, p + 34.345); return fract(p.x * p.y); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 p){ float a = .5, s = 0.; for (int i = 0; i < 5; i++) { s += a * noise(p); p = p * 2.03 + 17.1; a *= .5; } return s; }`;
/** The sun: high, behind the camera's left shoulder, as on a clear day at noon. */
const SUN = new Vector3(0.55, 0.78, 0.3).normalize();

export function startField(box: HTMLElement, chosen: (id: string | null) => void): Field {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches, small = Math.min(screen.width, innerWidth) < 760;
  const gl = new WebGLRenderer({ antialias: true, powerPreference: 'high-performance' }); gl.setPixelRatio(Math.min(devicePixelRatio, small ? 1.6 : 1.75)); box.append(gl.domElement);
  const over = document.createElement('div'); over.className = 'tags'; over.setAttribute('aria-hidden', 'true'); box.append(over);
  const scene = new Scene(), cam = new PerspectiveCamera(36, 1, 0.3, 1200), time = { value: 0 };
  const sun = new DirectionalLight('#fff6e4', 2.2), lamp = new DirectionalLight('#ffffff', 0.9); sun.position.copy(SUN).multiplyScalar(40); gl.shadowMap.enabled = true; sun.castShadow = true; sun.shadow.mapSize.set(small ? 1024 : 2048, small ? 1024 : 2048); sun.shadow.radius = 5; sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.03; Object.assign(sun.shadow.camera, { left: -17, right: 17, top: 17, bottom: -17, near: 1, far: 90 }); sun.shadow.camera.updateProjectionMatrix(); scene.add(sun, lamp, new HemisphereLight('#dcefff', '#e9d9ac', 1.75));
  const trash: { dispose(): void }[] = [gl], own = <T extends { dispose(): void }>(x: T) => { trash.push(x); return x; };

  // ---- sky: deep blue above, pale at the horizon, with heaps of cloud. One shader, so the sea can mirror it ----
  scene.add(new Mesh(own(new SphereGeometry(900, 48, 32)), own(new ShaderMaterial({ side: BackSide, depthWrite: false, uniforms: { time, sun: { value: SUN } }, vertexShader: 'varying vec3 d; void main(){ d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }', fragmentShader: `varying vec3 d; uniform float time; uniform vec3 sun; ${NOISE}
    float solid(vec3 p){ vec3 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); vec2 a = i.xy + i.z * vec2(37., 17.), b = a + vec2(37., 17.);
      return mix(mix(mix(hash(a), hash(a + vec2(1, 0)), f.x), mix(hash(a + vec2(0, 1)), hash(a + vec2(1, 1)), f.x), f.y), mix(mix(hash(b), hash(b + vec2(1, 0)), f.x), mix(hash(b + vec2(0, 1)), hash(b + vec2(1, 1)), f.x), f.y), f.z); }
    // Clouds lie on a flat layer high above, so they shrink and crowd toward the horizon as real ones do.
    float cloud(vec2 q){ vec3 p = vec3(q * .9 + vec2(time * .006, 0.), 3.); float s = 0., k = .5; for (int i = 0; i < 6; i++) { s += k * solid(p); p = p * 2.07 + 9.7; k *= .5; } return s; }
    void main(){ vec3 n = normalize(d); float e = max(n.y, 0.), near = max(dot(n, sun), 0.);
      vec3 c = mix(vec3(.60, .82, .96), vec3(.17, .50, .88), smoothstep(.0, .22, e)); c = mix(c, vec3(.04, .27, .70), smoothstep(.16, .8, e)); c += vec3(1., .95, .8) * pow(near, 60.) * .5;
      vec2 q = n.xz / (e + .13) * 1.15; float m = cloud(q), fade = smoothstep(.015, .09, e) * (1. - smoothstep(.5, .85, e)), body = smoothstep(.5, .66, m) * fade;
      float lit = smoothstep(-.02, .1, m - cloud(q + sun.xz * .1)), thick = smoothstep(.56, .8, m);
      vec3 w = mix(vec3(.60, .69, .82), vec3(1.), clamp(lit + .35 - thick * .3, 0., 1.)); c = mix(c, mix(w, vec3(.84, .90, .97), smoothstep(.12, .02, e) * .6), body);
      float wisp = smoothstep(.5, .9, noise(n.xz / (e + .3) * vec2(2., 9.) + 40.)) * smoothstep(.2, .5, e) * .2; c = mix(c, vec3(1.), wisp);
      gl_FragColor = vec4(c, 1.); }` }))));

  // ---- the sea: it mirrors the sky, shows its own colour where you look down into it, and glitters under the sun ----
  const water = new Reflector(own(new PlaneGeometry(1800, 1800)), { textureWidth: small ? 512 : 1024, textureHeight: small ? 512 : 1024, clipBias: 0.003, multisample: small ? 0 : 4, shader: {
    name: 'Sea', uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null }, time: { value: 0 }, sun: { value: SUN } },
    vertexShader: 'uniform mat4 textureMatrix; varying vec4 uv4; varying vec3 w; void main(){ uv4 = textureMatrix * vec4(position, 1.); w = (modelMatrix * vec4(position, 1.)).xyz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
    fragmentShader: `uniform sampler2D tDiffuse; uniform float time; uniform vec3 sun; varying vec4 uv4; varying vec3 w; ${NOISE}
      float swell(vec2 p){ return noise(p * .55 + vec2(time * .46, time * .18)) * .6 + noise(p * 1.45 - vec2(time * .55, time * .3)) * .28 + noise(p * 3.7 + vec2(time * .8, -time * .6)) * .12; }
      void main(){ vec2 p = w.xz; float d = distance(cameraPosition, w), out1 = length(p), soft = 1. / (1. + d * .012);
        float h = swell(p); vec2 g = vec2(swell(p + vec2(.18, 0.)) - h, swell(p + vec2(0., .18)) - h) / .18; vec3 n = normalize(vec3(-g.x * .7 * soft, 1., -g.y * .7 * soft)), v = normalize(cameraPosition - w);
        vec4 u = uv4; u.xy += n.xz * u.w * .22 * exp(-d * .03); vec3 sky = texture2DProj(tDiffuse, u).rgb;
        // Pale over the sand near the bank, turquoise further out, deep blue toward the horizon.
        float deep = smoothstep(${BANK}., ${BANK + 34}., out1); vec3 body = mix(mix(vec3(.50, .94, .88), vec3(.03, .72, .84), smoothstep(0., .45, deep)), vec3(.01, .36, .70), smoothstep(.35, 1., deep) * smoothstep(40., 260., d));
        float lines = pow(1. - abs(noise(p * 1.1 + vec2(time * .2, 0.)) * 2. - 1.), 7.) + pow(1. - abs(noise(p * 1.7 - vec2(0., time * .25)) * 2. - 1.), 7.); body += vec3(.30, .34, .26) * lines * (1. - deep) * .5;
        // How much water lies over the sand here. Thin water lets the sand show through.
        float under = .5 * (1. - dot(p, p) / (${BANK}. * ${BANK}.)), depth = w.y - under; body = mix(vec3(.95, .93, .78), body, smoothstep(0., .13, depth) * .85 + .15);
        // Waves that roll in toward the sand, one after another.
        float off = out1 - ${BANK}., roll = sin(off * 1.15 + time * 1.5 + noise(p * .22) * 5.), crest = smoothstep(.84, 1., roll) * smoothstep(12., 2., off) * smoothstep(-3., 0., off); body = mix(body, vec3(.90, 1., .98), crest * (.35 + .3 * noise(p * 5. + time)));
        float f = .03 + .97 * pow(1. - max(dot(v, n), 0.), 5.); vec3 c = mix(body, sky, min(f, .62));
        vec3 r = reflect(-v, normalize(vec3(n.x * 2.4, 1., n.z * 2.4))); c += vec3(1., .97, .88) * (pow(max(dot(r, sun), 0.), 380.) * 2.2 + pow(max(dot(r, sun), 0.), 40.) * .12);
        float lip = smoothstep(.07 + .04 * noise(p * 1.3 + time * .3), 0., depth), lace = smoothstep(.22, .06, depth) * smoothstep(.55, .8, noise(p * 3.2 + vec2(time * .35, -time * .2))); c = mix(c, vec3(1.), clamp(lip * (.6 + .4 * noise(p * 6. + time)) + lace * .5, 0., 1.));
        gl_FragColor = vec4(c, 1.); }`,
  } });
  water.rotation.x = -Math.PI / 2; own(water); own(water.getRenderTarget()); own(water.material as ShaderMaterial); scene.add(water);

  // ---- sand: the bank the agents stand on, and the small island far out ----
  const tide = { value: 0.06 }, HIGH = 0.125;
  const sandOf = (wet: number) => own(new ShaderMaterial({ uniforms: { wet: { value: wet }, tide }, vertexShader: 'varying vec3 w; void main(){ w = (modelMatrix * vec4(position, 1.)).xyz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }', fragmentShader: `varying vec3 w; uniform float wet, tide; ${NOISE}
    void main(){ vec2 p = w.xz; float grain = noise(p * 38.) * .05 + noise(p * 9.) * .04, rip = sin((p.x * .8 + p.y * .5) * 5. + noise(p * .7) * 7.) * .018;
      vec3 c = vec3(.97, .91, .76) + grain + rip - .05; c = mix(c, vec3(.80, .71, .54), smoothstep(wet + .1, wet - .12, w.y) * .75); float reach = ${HIGH} + (noise(p * .9) - .5) * .03; c = mix(c, vec3(.71, .62, .46), smoothstep(reach + .02, reach - .01, w.y) * .6); c += vec3(.16, .20, .22) * smoothstep(tide + .05, tide, w.y) * smoothstep(tide - .02, tide, w.y); gl_FragColor = vec4(c, 1.); }` }));
  const bank = own(new PlaneGeometry(2 * BANK + 6, 2 * BANK + 6, 72, 72)); bank.rotateX(-Math.PI / 2); { const q = bank.attributes.position; for (let i = 0; i < q.count; i++) { const x = q.getX(i), z = q.getZ(i); q.setY(i, 0.5 * (1 - (x * x + z * z) / (BANK * BANK))); } }
  scene.add(new Mesh(bank, sandOf(0.1))); { const m = new Mesh(bank, own(new ShadowMaterial({ opacity: 0.3, color: '#4a3a1c', polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }))); m.receiveShadow = true; m.renderOrder = 1; scene.add(m); }
  const put = (m: Mesh, scale: [number, number, number] | null, at?: [number, number, number]) => { if (scale) m.scale.set(...scale); if (at) m.position.set(...at); return m; };
  const isle = new Group(), dome = own(new SphereGeometry(1, 40, 14, 0, 6.2832, 0, 1.5708)); isle.add(put(new Mesh(dome, sandOf(0.25)), [13, 1.5, 8]));
  const bark = own(new MeshStandardMaterial({ color: '#7d6248', roughness: 0.95 })), leaf = own(new MeshStandardMaterial({ color: '#3f8a2c', roughness: 0.7, side: DoubleSide })), nut = own(new SphereGeometry(0.22, 10, 8)), husk = own(new MeshStandardMaterial({ color: '#5a4630', roughness: 0.9 }));
  // One frond: a long leaf cut into leaflets, drooping more toward its tip.
  const frondShape = new Shape(); { const L = 4.3, T = 15; frondShape.moveTo(0, 0.05); for (let i = 1; i <= T; i++) { const x = (i / T) * L, wd = 0.72 * Math.sin(Math.PI * Math.min(1, 0.12 + 0.88 * (i / T)) ** 0.75); frondShape.lineTo(x - L / T * 0.45, wd); frondShape.lineTo(x, 0.05 + wd * 0.12); } for (let i = T; i >= 1; i--) { const x = (i / T) * L, wd = 0.72 * Math.sin(Math.PI * Math.min(1, 0.12 + 0.88 * (i / T)) ** 0.75); frondShape.lineTo(x, -0.05 - wd * 0.12); frondShape.lineTo(x - L / T * 0.45, -wd); } frondShape.lineTo(0, -0.05); }
  const frond = own(new ShapeGeometry(frondShape, 1)); { const q = frond.attributes.position; for (let i = 0; i < q.count; i++) { const x = q.getX(i), y = q.getY(i); q.setXYZ(i, x, 0.55 * x - 0.2 * x * x - Math.abs(y) * 0.55, y); } frond.computeVertexNormals(); }
  const crowns: Group[] = [];
  for (const [px, pz, tall, lean, turn] of [[-3.2, 0.5, 8.6, 1.9, 0.4], [1.2, -0.6, 7.2, -1.4, 2.2], [4.8, 0.8, 9.4, 2.4, 4.1]] as const) {
    const top = new Vector3(px + Math.cos(turn) * lean, 1.1 + tall, pz + Math.sin(turn) * lean), trunk = own(new TubeGeometry(new QuadraticBezierCurve3(new Vector3(px, 0.9, pz), new Vector3(px, 1.1 + tall * 0.6, pz), top), 14, 0.2, 7));
    const crown = new Group(); crown.position.copy(top); for (let i = 0; i < 11; i++) { const f = new Mesh(frond, leaf); f.rotation.set(0, (i / 11) * 6.2832 + turn, 0.12 + (i % 3) * 0.16); crown.add(f); } for (let i = 0; i < 3; i++) { const c = new Mesh(nut, husk); c.position.set(Math.cos(i * 2.1) * 0.26, -0.3, Math.sin(i * 2.1) * 0.26); crown.add(c); }
    crowns.push(crown); isle.add(new Mesh(trunk, bark), crown);
  }
  const isleAt = small ? -3.05 : -3.34; isle.position.set(Math.sin(isleAt) * 135, 0, Math.cos(isleAt) * 135); isle.rotation.y = 0.5; scene.add(isle);

  // ---- a sailing boat far out ----
  const boat = new Group(), sail = own(new MeshStandardMaterial({ color: '#ffffff', roughness: 0.55, side: DoubleSide })), tri = (pts: [number, number][]) => { const sh = new Shape(); sh.moveTo(...pts[0]); sh.lineTo(...pts[1]); sh.lineTo(...pts[2]); return own(new ShapeGeometry(sh)); };
  boat.add(put(new Mesh(own(new SphereGeometry(1, 20, 10, 0, 6.2832, 1.5708, 1.5708)), own(new MeshStandardMaterial({ color: '#f4f1ea', roughness: 0.5 }))), [4.4, 1.5, 1.15], [0, 0.75, 0]));
  boat.add(put(new Mesh(own(new CylinderGeometry(0.07, 0.09, 11, 6)), own(new MeshStandardMaterial({ color: '#cfc8bb' }))), null, [0.3, 6.2, 0]), new Mesh(tri([[0.15, 1.3], [0.15, 11.5], [-3.9, 1.3]]), sail), new Mesh(tri([[0.5, 1.6], [0.5, 10.4], [3.7, 1.2]]), sail));
  const boatAt = small ? -2.8 : -2.5; scene.add(boat);

  // ---- fish: some leap, and schools pass in the shallows ----
  const rand = (a: number, b: number) => a + Math.random() * (b - a);
  const side = new Shape(); side.moveTo(0.5, 0); side.quadraticCurveTo(0.22, 0.21, -0.14, 0.13); side.quadraticCurveTo(-0.34, 0.07, -0.42, 0.035); side.lineTo(-0.64, 0.21); side.quadraticCurveTo(-0.55, 0, -0.64, -0.21); side.lineTo(-0.42, -0.035); side.quadraticCurveTo(-0.34, -0.08, -0.14, -0.15); side.quadraticCurveTo(0.22, -0.2, 0.5, 0);
  const plump = own(new ExtrudeGeometry(side, { depth: 0.05, bevelEnabled: true, bevelThickness: 0.055, bevelSize: 0.035, bevelSegments: 5, curveSegments: 14 })); plump.translate(0, 0, -0.025);
  const top = new Shape(); top.moveTo(0.12, 0.12); top.quadraticCurveTo(-0.02, 0.33, -0.2, 0.3); top.lineTo(-0.16, 0.1); const dorsal = own(new ShapeGeometry(top)), pupil = own(new MeshBasicMaterial({ color: '#10202c' })), dot = own(new SphereGeometry(0.022, 8, 6));
  const ring = own(new RingGeometry(0.72, 1, 40)); ring.rotateX(-Math.PI / 2);
  const fish = Array.from({ length: small ? 3 : 5 }, (_, i) => {
    const skin = own(new MeshStandardMaterial({ color: ['#ff8a3d', '#ffd23f', '#3d9cf5', '#ff6f61', '#b9dcea'][i], roughness: 0.28, metalness: 0.25, side: DoubleSide })), g = new Group(); g.add(new Mesh(plump, skin), new Mesh(dorsal, skin));
    for (const z of [-0.085, 0.085]) { const e = new Mesh(dot, pupil); e.position.set(0.33, 0.035, z); g.add(e); }
    const splash = [0, 1].map(() => { const m = new Mesh(ring, own(new MeshBasicMaterial({ color: '#fff', transparent: true, opacity: 0, depthWrite: false }))); m.visible = false; scene.add(m); return m; });
    g.visible = false; scene.add(g); return { g, splash, wait: 1.5 + i * 1.7, t: 0, x: 0, z: 0, dir: 0, far: 2.6, high: 1.2, size: 1 };
  });
  const flat = own(new ShapeGeometry(side, 10)); flat.rotateX(-Math.PI / 2); const shade = own(new MeshBasicMaterial({ color: '#0a5876', transparent: true, opacity: 0.42, depthWrite: false }));
  const schools = Array.from({ length: small ? 2 : 3 }, (_, k) => { const g = new Group(); g.position.y = 0.03; const all = Array.from({ length: 7 }, () => { const m = new Mesh(flat, shade); m.scale.setScalar(rand(0.5, 0.8)); m.position.set(rand(-1.5, 1.5), 0, rand(-0.9, 0.9)); m.userData.beat = rand(0, 6); g.add(m); return m; }); scene.add(g); return { g, all, at: k * 2.3 + 0.6, r: BANK + 2.6 + k * 1.5, way: k % 2 ? -1 : 1 }; });

  // ---- the characters, given a body from the same drawing the rest of the site uses ----
  function soft() { const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d')!, g = x.createRadialGradient(32, 32, 0, 32, 32, 32); g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.55, 'rgba(255,255,255,.5)'); g.addColorStop(1, 'rgba(255,255,255,0)'); x.fillStyle = g; x.fillRect(0, 0, 64, 64); return new CanvasTexture(c); }
  const S = 1.4 / 300, white = own(new MeshStandardMaterial({ color: '#fff', roughness: 0.35, emissive: '#fff', emissiveIntensity: 0.35 })), eye = own(new SphereGeometry(1, 20, 14)), foot = own(new SphereGeometry(1, 20, 14)), disc = own(new CircleGeometry(0.62, 28)), dark = own(new MeshBasicMaterial({ color: '#4a3a1c', map: own(soft()), transparent: true, opacity: 0.42, depthWrite: false }));
  const skins = COLOURS.map(([a, b]) => [a, b].map((c) => own(new MeshPhysicalMaterial({ color: c, roughness: 0.46, clearcoat: 0.45, clearcoatRoughness: 0.32, sheen: 0.5, sheenRoughness: 0.5, sheenColor: '#ffffff' }))));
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
      if (mood === 'happy') m = new Mesh(stroke('happy', () => new QuadraticBezierCurve3(new Vector3(-19.5, -8, 0), new Vector3(0, 24, 0), new Vector3(19.5, -8, 0))), white);
      else if (mood === 'asleep') m = new Mesh(stroke('asleep', () => new QuadraticBezierCurve3(new Vector3(-18.7, -1, 0), new Vector3(0, -17, 0), new Vector3(18.7, -1, 0))), white);
      else { m = new Mesh(eye, white); m.scale.set(rx, ry, 7); m.rotation.z = (-t * Math.PI) / 180; m.userData.blink = ry; const p = new Mesh(eye, pupil); p.scale.set(0.58, 0.58, 0.5); p.position.set(x < b.x + 150 ? 0.14 : -0.14, -0.04, 0.66); m.add(p); } // the pupil sits a little toward the nose, as in the flat drawing
      m.position.set(x - b.x - 150, b.y + 280 - y, Z); g.add(m);
    });
  }
  type One = { w: Walker; g: Group; body: Mesh; feet: Mesh[]; face: Group; sh: Mesh; x: number; z: number; tx: number; tz: number; wait: number; beat: number; dir: number; look: number | null; tag: HTMLElement; wide: number; until: number; blink: number };
  const all = new Map<string, One>(); let grow = 1; const sizeFor = () => Math.min(1, Math.max(0.6, 1.1 - 0.33 * Math.log10(Math.max(1, all.size))));
  const spot = (x: number, z: number, d: number): [number, number] => { for (let i = 0; i < 30; i++) { const a = x + rand(-d, d), b = z + rand(-d, d); if (Math.hypot(a, b) < Math.min(ROAM, 3.5 + Math.sqrt(all.size) * 2) && Math.hypot(a - 4.7, b - 18) > 9 && ![...all.values()].some((o) => Math.hypot(o.x - a, o.z - b) < 1.35 * sizeFor())) return [a, b]; } return [rand(-6, 6), rand(-6, 6)]; };
  const NS = 'http://www.w3.org/2000/svg';
  const label = (o: One, text: string, mark?: Walker['mark']) => {
    const key = `${text}\n${mark?.path ?? mark?.letter ?? ''}`; if (o.tag.dataset.k === key) return; o.tag.dataset.k = key; o.tag.textContent = text; o.wide = 0; if (!mark) return;
    const b = document.createElement('i'), s = document.createElementNS(NS, 'svg'); s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('aria-hidden', 'true');
    if (mark.path) {
      if (mark.details) s.setAttribute('class', 'beach-badge');
      for (const [fill, path] of layersOf(mark)) {
        const d = document.createElementNS(NS, 'path');
        d.setAttribute('d', path); d.setAttribute('fill', fill); s.append(d);
      }
    } else { const c = document.createElementNS(NS, 'circle'), l = document.createElementNS(NS, 'text'); for (const [k, v] of [['cx', '12'], ['cy', '12'], ['r', '12'], ['fill', mark.colour]]) c.setAttribute(k, v); for (const [k, v] of [['x', '12'], ['y', '16.6'], ['text-anchor', 'middle'], ['font-size', '13'], ['font-weight', '700'], ['fill', '#fff']]) l.setAttribute(k, v); l.textContent = mark.letter ?? ''; s.append(c, l); }
    b.append(s); o.tag.prepend(b);
  };
  function agents(l: Walker[]) {
    const keep = new Set(l.map((w) => w.id));
    for (const [id, o] of all) if (!keep.has(id)) { scene.remove(o.g, o.sh); o.tag.remove(); all.delete(id); }
    for (const w of l) {
      const k = looks(w.id), b = BODIES[k.body], had = all.get(w.id); if (had) { if (had.w.mood !== w.mood) face(had.face, b, w.mood); had.w = w; if (!had.until) label(had, w.name, w.mark); continue; }
      const g = new Group(), inner = new Group(), [skin, sole] = skins[k.colour], body = new Mesh(bodies[k.body], skin), fc = new Group(), feet = b.feet.map(([x, y, fw, fh]) => { const f = new Mesh(foot, sole); f.position.set(x + fw / 2 - b.x - 150, b.y + 280 - y - fh / 2, 6); f.scale.set(fw / 2, fh / 2, 27); f.userData.y = f.position.y; return f; });
      face(fc, b, w.mood); body.castShadow = true; for (const f of feet) f.castShadow = true; inner.add(body, fc, ...feet); inner.scale.setScalar(S); g.add(inner); const sh = new Mesh(disc, dark); sh.rotation.x = -Math.PI / 2;
      const [x, z] = spot(0, 1, Math.min(10, 3 + l.length * 0.45)), tag = document.createElement('div'); tag.className = 'tag'; over.append(tag); body.userData.id = w.id; scene.add(g, sh);
      all.set(w.id, { w, g, body, feet, face: fc, sh, x, z, tx: x, tz: z, wait: rand(0, 5), beat: rand(0, 6), dir: 0, look: rand(-0.5, 0.5), tag, wide: 0, until: 0, blink: rand(1, 5) }); label(all.get(w.id)!, w.name, w.mark);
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
    for (const o of all.values()) { v.set(o.x, o.g.position.y + 0.7 * grow, o.z).project(cam); if (v.z > 1) continue; const reach = Math.max(26, (h * 1.25) / (0.65 * o.g.position.distanceTo(cam.position))), d = Math.hypot(((v.x + 1) / 2) * w - px, ((1 - v.y) / 2) * h - py) / reach; if (d < near) { near = d; best = o.w.id; } }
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
  const MOVES = ['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'], press = (e: KeyboardEvent) => { const k = e.key.toLowerCase(); if (full && !(e.target instanceof Element && e.target.closest('select, [role="combobox"]')) && MOVES.includes(k) && !e.metaKey && !e.ctrlKey) { e.preventDefault(); keys.add(k); pick(null); } }, lift = (e: KeyboardEvent) => { keys.delete(e.key.toLowerCase()); }, blur = () => keys.clear(); addEventListener('keydown', press); addEventListener('keyup', lift); addEventListener('blur', blur);
  const io = new IntersectionObserver(([e]) => { seen = e.isIntersecting; }); io.observe(box);
  function pick(id: string | null) { picked = id; if (id) want.d = Math.min(want.d, 11); }
  function center() { pick(null); Object.assign(want, HOME, { yaw: HOME.yaw + Math.round((want.yaw - HOME.yaw) / 6.28319) * 6.28319 }); }

  // ---- frames ----
  const ease = (r: number, dt: number) => (still ? 1 : 1 - Math.exp(-r * dt));
  function tags(list: One[]) { // the nearest names win, so that none lie on top of each other
    const taken: [number, number, number, number][] = [];
    for (const o of list.map((o) => ({ o, far: o.g.position.distanceTo(cam.position) - (o.until ? 90 : o.w.id === over1 || o.w.id === picked ? 60 : 0) })).sort((a, b) => a.far - b.far).map((x) => x.o)) {
      v.set(o.x, o.g.position.y + 1.57 * grow, o.z).project(cam); const x = ((v.x + 1) / 2) * w, y = ((1 - v.y) / 2) * h; if (!o.wide) o.wide = o.tag.offsetWidth; const tall = o.until ? o.tag.offsetHeight : 28, r: [number, number, number, number] = [x - o.wide / 2, y - tall, x + o.wide / 2, y];
      const show = v.z < 1 && r[0] >= 4 && r[2] <= w - 4 && r[1] > (full ? 60 : h * 0.48) && y < h - 66 && !taken.some((t) => r[0] < t[2] && r[2] > t[0] && r[1] < t[3] && r[3] > t[1]); o.tag.style.opacity = show ? '1' : '0'; if (show) { taken.push(r); o.tag.style.transform = `translate(-50%,-100%) translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`; o.tag.style.zIndex = o.until ? '9' : '1'; }
    }
  }
  const wet = (f: (typeof fish)[number], along: number) => { const m = f.splash.find((x) => !x.visible) ?? f.splash[0]; m.position.set(f.x + Math.cos(f.dir) * along * f.far, tide.value + 0.04, f.z - Math.sin(f.dir) * along * f.far); m.userData.t = 0; m.visible = true; };
  let animation = 0;
  function frame(t: number) {
    if (dead) return; animation = requestAnimationFrame(frame); const dt = Math.min(0.05, (t - last) / 1000); last = t; if (!seen || document.hidden || !w) return; if (!still) time.value += dt; (water.material as ShaderMaterial).uniforms.time.value = time.value;
    const T = time.value; tide.value = Math.max(0.004, 0.06 + 0.052 * Math.sin(T * 0.5) + 0.012 * Math.sin(T * 1.3 + 1)); water.position.y = tide.value;
    const lap = T * 0.02, bx = Math.sin(boatAt) * 175 + Math.cos(lap) * 26, bz = Math.cos(boatAt) * 175 + Math.sin(lap) * 14; boat.position.set(bx, Math.sin(T * 0.9) * 0.18, bz); boat.rotation.set(Math.sin(T * 0.7) * 0.04, Math.atan2(-Math.sin(lap) * 26, Math.cos(lap) * 14) + Math.PI / 2, Math.sin(T * 0.9 + 1) * 0.03);
    crowns.forEach((c, i) => { c.rotation.set(Math.sin(T * 0.8 + i) * 0.05, 0, Math.sin(T * 0.6 + i * 2) * 0.06); });
    for (const f of fish) {
      for (const m of f.splash) if (m.visible) { const k = (m.userData.t += dt / 0.9); m.scale.setScalar(0.25 + k * 1.1); (m.material as MeshBasicMaterial).opacity = 0.7 * (1 - k); if (k >= 1) m.visible = false; }
      if (still) continue;
      if (!f.g.visible) { if ((f.wait -= dt) > 0) continue; const a = now.yaw + Math.PI + rand(-0.9, 0.9), r = rand(BANK + 4, BANK + 16); f.x = Math.sin(a) * r; f.z = Math.cos(a) * r; f.dir = rand(0, 6.2832); f.far = rand(2.2, 3.6); f.high = rand(0.9, 1.5); f.size = rand(0.8, 1.15); f.g.scale.setScalar(f.size); f.t = 0; f.g.visible = true; wet(f, -0.5); }
      const was = f.t; f.t += dt / 1.1; if (was < 0.93 && f.t >= 0.93) wet(f, 0.43); if (f.t >= 1) { f.g.visible = false; f.wait = rand(2.5, 8); continue; }
      const along = (f.t - 0.5) * f.far, up1 = 4 * f.high * f.t * (1 - f.t) - 0.15; f.g.position.set(f.x + Math.cos(f.dir) * along, up1, f.z - Math.sin(f.dir) * along); f.g.rotation.set(0, f.dir, Math.atan2(4 * f.high * (1 - 2 * f.t), f.far));
    }
    for (const s of schools) { if (!still) s.at += dt * 0.035 * s.way; const r = s.r + Math.sin(T * 0.21 + s.r) * 0.8; s.g.position.set(Math.sin(s.at) * r, tide.value + 0.03, Math.cos(s.at) * r); s.g.rotation.y = s.at + (s.way > 0 ? 0 : Math.PI); for (const m of s.all) m.rotation.y = Math.sin(T * 7 + m.userData.beat) * 0.22; }
    if (keys.size) { const f = (keys.has('w') || keys.has('arrowup') ? 1 : 0) - (keys.has('s') || keys.has('arrowdown') ? 1 : 0), s = (keys.has('d') || keys.has('arrowright') ? 1 : 0) - (keys.has('a') || keys.has('arrowleft') ? 1 : 0), v2 = dt * 9; want.x += (-Math.sin(want.yaw) * f + Math.cos(want.yaw) * s) * v2; want.z += (-Math.cos(want.yaw) * f - Math.sin(want.yaw) * s) * v2; const r = Math.hypot(want.x, want.z); if (r > 18) { want.x *= 18 / r; want.z *= 18 / r; } }
    const p = picked ? all.get(picked) : null; if (p) { want.x = p.x; want.z = p.z; }
    const k = ease(5, dt); for (const n of ['yaw', 'pitch', 'd', 'x', 'z'] as const) now[n] += (want[n] - now[n]) * k; aim();
    grow += (sizeFor() - grow) * ease(2.5, dt);
    for (const o of all.values()) {
      if (o.until && t > o.until) { o.until = 0; o.tag.classList.remove('says'); label(o, o.w.name, o.w.mark); }
      const dx = o.tx - o.x, dz = o.tz - o.z, far = Math.hypot(dx, dz); let up = 0, sway = 0, face1 = cam.position.x === o.x ? 0 : Math.atan2(cam.position.x - o.x, cam.position.z - o.z);
      if (still) { o.x = o.tx; o.z = o.tz; } else if (far > 0.08 && picked !== o.w.id) {
        const sp = Math.min(far, (o.until ? 2.6 : 1.15) * dt); o.x += (dx / far) * sp; o.z += (dz / far) * sp; o.beat += dt * (o.until ? 10 : 7.2); up = Math.abs(Math.sin(o.beat)) * 0.11; sway = Math.sin(o.beat) * 0.075; face1 = Math.atan2(dx, dz); if (!o.until) o.look = rand(-0.6, 0.6);
      } else { if (o.until && o.look !== null) face1 = o.look; else if (o.look !== null) face1 += picked === o.w.id ? 0 : o.look; if (o.until) { o.beat += dt * 8; up = Math.max(0, Math.sin(o.beat)) * 0.1; } if ((o.wait -= dt) < 0) { o.wait = rand(3, 11); if (o.w.mood !== 'asleep') [o.tx, o.tz] = spot(o.x, o.z, 4.5); } }
      const turn = Math.atan2(Math.sin(face1 - o.dir), Math.cos(face1 - o.dir)); o.dir += turn * ease(6, dt); const y = height(o.x, o.z) + 0.04, breath = Math.sin(t / 620 + o.beat) * 0.012;
      o.g.position.set(o.x, y + up, o.z); o.g.rotation.set(0, o.dir, sway); o.g.scale.set((1 - breath) * grow, (1 + breath + up * 0.25) * grow, grow); o.sh.position.set(o.x, y + 0.03, o.z); o.sh.scale.setScalar((1 - up * 1.4) * grow);
      o.feet.forEach((f, i) => { f.position.y = f.userData.y + (sway ? Math.max(0, Math.sin(o.beat + i * Math.PI)) * 20 : 0); });
      if ((o.blink -= dt) < 0) o.blink = rand(2, 6); for (const m of o.face.children) if (m.userData.blink) m.scale.y = m.userData.blink * (o.blink < 0.13 && !still ? 0.1 : 1);
    }
    gl.render(scene, cam); tags([...all.values()]);
  }
  animation = requestAnimationFrame(frame);
  return {
    agents, say, pick, center,
    full: (on) => { full = on; c.style.touchAction = on ? 'none' : 'pan-y'; keys.clear(); if (!on) center(); size(); },
    stop: () => { dead = true; cancelAnimationFrame(animation); c.removeEventListener('wheel', wheel); ro.disconnect(); io.disconnect(); removeEventListener('keydown', press); removeEventListener('keyup', lift); removeEventListener('blur', blur); for (const x of trash) x.dispose(); gl.forceContextLoss(); box.replaceChildren(); },
  };
}
