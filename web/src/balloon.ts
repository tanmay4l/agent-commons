// The flat drawings of characters.ts, blown up like balloons. Used by the camp and by the roadmap.
import { ExtrudeGeometry, Shape, Vector2, type BufferGeometry } from 'three';
import { SVGLoader } from 'three/addons/loaders/SVGLoader.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { BODIES } from './characters';

/** One body, 300 units large, standing on y = 0 with its middle at x = 0. */
export function balloon(body: number): BufferGeometry {
  const b = BODIES[body], out = new SVGLoader().parse(`<svg xmlns="http://www.w3.org/2000/svg"><path d="${b.d}"/></svg>`).paths[0].toShapes()[0].getPoints(14).map((p) => new Vector2(p.x - b.x - 150, b.y + 280 - p.y));
  const raw = new ExtrudeGeometry(new Shape(out), { depth: 34, bevelThickness: 46, bevelSize: 21, bevelOffset: -21, bevelSegments: 9, curveSegments: 14 }); raw.translate(0, 0, -17); raw.deleteAttribute('normal'); raw.deleteAttribute('uv');
  const g = mergeVertices(raw, 0.05); raw.dispose(); g.computeVertexNormals(); g.computeBoundingBox(); return g;
}
