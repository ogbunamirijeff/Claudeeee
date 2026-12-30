/** Ground cover raster, terrain tiles and water surfaces. */
import * as THREE from 'three';
import type { City, Pt } from './data';
import { type HeightField, LAKE_Y, WATER_Y } from './heightfield';
import { U, terrainMaterial, waterMaterial } from './materials';
import { ringArea } from './util';
import { isDowntown, isUrban } from './places';
import { type Culled } from './util';

/** Red = grass, green = asphalt lot, blue = sand, black = paving. */
export function coverTexture(city: City): THREE.CanvasTexture {
  const b = city.bounds;
  const W = b.x1 - b.x0;
  const H = b.z1 - b.z0;
  const cv = document.createElement('canvas');
  cv.height = 4096;
  cv.width = Math.round((4096 * W) / H);
  const g = cv.getContext('2d', { alpha: false })!;
  const sx = cv.width / W;
  const sz = cv.height / H;
  // Base: lawns in the residential neighbourhoods, paving in the urban core.
  g.fillStyle = '#d00000';
  g.fillRect(0, 0, cv.width, cv.height);
  const step = 40;
  for (let z = b.z0; z < b.z1; z += step)
    for (let x = b.x0; x < b.x1; x += step) {
      const cx = x + step / 2;
      const cz = z + step / 2;
      if (!isUrban(cx, cz)) continue;
      g.fillStyle = isDowntown(cx, cz) || ((x * 7 + z * 13) | 0) % 3 ? '#000000' : '#006000';
      g.fillRect((x - b.x0) * sx - 1, (z - b.z0) * sz - 1, step * sx + 2, step * sz + 2);
    }
  const draw = (rings: Pt[][]) => {
    g.beginPath();
    for (const r of rings) {
      r.forEach(([x, z], i) =>
        i ? g.lineTo((x - b.x0) * sx, (z - b.z0) * sz) : g.moveTo((x - b.x0) * sx, (z - b.z0) * sz),
      );
      g.closePath();
    }
    g.fill('evenodd');
  };
  const col = {
    paved: '#200000',
    parking: '#00ff00',
    grass: '#ff0000',
    wood: '#ff0000',
    pitch: '#c02000',
    sand: '#0000ff',
  };
  for (const kind of ['paved', 'grass', 'wood', 'parking', 'pitch', 'sand'] as const) {
    g.fillStyle = col[kind];
    for (const a of city.areas) if (a.kind === kind) draw(a.rings);
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.NoColorSpace;
  t.anisotropy = 4;
  U.uCover.value = t;
  U.uCoverBox.value.set(b.x0, b.z0, W, H);
  return t;
}

export function buildTerrain(hf: HeightField, scene: THREE.Object3D, culled: Culled[]) {
  const mat = terrainMaterial();
  const T = 24;
  const flat: number[] = [];
  const flatIdx: number[] = [];
  const chunks = new Map<
    string,
    { pos: number[]; nor: number[]; idx: number[]; x: number; z: number }
  >();
  const { nx, nz, cell, x0, z0, h } = hf;
  const quad = (ax: number, az: number, bx: number, bz: number) => {
    const i = flat.length / 3;
    flat.push(ax, 0, az, bx, 0, az, bx, 0, bz, ax, 0, bz);
    flatIdx.push(i, i + 2, i + 1, i, i + 3, i + 2);
  };
  for (let tj = 0; tj < (nz - 1) / T; tj++)
    for (let ti = 0; ti < (nx - 1) / T; ti++) {
      let level = true;
      for (let j = 0; j <= T && level; j++)
        for (let i = 0; i <= T; i++)
          if (Math.abs(h[(tj * T + j) * nx + ti * T + i]) > 0.004) {
            level = false;
            break;
          }
      const ox = x0 + ti * T * cell;
      const oz = z0 + tj * T * cell;
      if (level) {
        quad(ox, oz, ox + T * cell, oz + T * cell);
        continue;
      }
      const key = `${ti >> 2},${tj >> 2}`;
      let c = chunks.get(key);
      if (!c)
        chunks.set(
          key,
          (c = {
            pos: [],
            nor: [],
            idx: [],
            x: x0 + ((ti >> 2) + 0.5) * 384,
            z: z0 + ((tj >> 2) + 0.5) * 384,
          }),
        );
      const base = c.pos.length / 3;
      const at = (i: number, j: number) =>
        h[Math.min(nz - 1, Math.max(0, j)) * nx + Math.min(nx - 1, Math.max(0, i))];
      for (let j = 0; j <= T; j++)
        for (let i = 0; i <= T; i++) {
          const gi = ti * T + i;
          const gj = tj * T + j;
          const dx = (at(gi - 1, gj) - at(gi + 1, gj)) / (2 * cell);
          const dz = (at(gi, gj - 1) - at(gi, gj + 1)) / (2 * cell);
          const l = Math.hypot(dx, 1, dz);
          c.pos.push(x0 + gi * cell, at(gi, gj), z0 + gj * cell);
          c.nor.push(dx / l, 1 / l, dz / l);
          if (i < T && j < T) {
            const k = base + j * (T + 1) + i;
            c.idx.push(k, k + T + 1, k + 1, k + 1, k + T + 1, k + T + 2);
          }
        }
    }
  // Flat apron out to the horizon.
  const X0 = x0,
    Z0 = z0,
    X1 = x0 + (nx - 1) * cell,
    Z1 = z0 + (nz - 1) * cell,
    F = 14000;
  quad(-F, -F, F, Z0);
  quad(-F, Z1, F, F);
  quad(-F, Z0, X0, Z1);
  quad(X1, Z0, F, Z1);
  const add = (pos: number[], nor: number[] | null, idx: number[]) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute(
      'normal',
      new THREE.Float32BufferAttribute(nor ?? pos.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3),
    );
    g.setIndex(idx);
    const m = new THREE.Mesh(g, mat);
    m.receiveShadow = true;
    scene.add(m);
    return m;
  };
  add(flat, null, flatIdx);
  for (const c of chunks.values())
    culled.push({ obj: add(c.pos, c.nor, c.idx), x: c.x, z: c.z, range: 4500 });
}

export function buildWater(city: City, scene: THREE.Object3D): THREE.Mesh {
  const pos: number[] = [];
  const idx: number[] = [];
  for (const w of city.water) {
    const y = w.kind === 'river' ? WATER_Y : w.kind === 'lake' ? LAKE_Y : 0.06;
    const all = w.rings.map((r) => r.map(([x, z]) => new THREE.Vector2(x, z)));
    if (w.name === 'Mecom Fountain') continue; // built by hand in landmarks.ts
    const base = pos.length / 3;
    const tris = THREE.ShapeUtils.triangulateShape(all[0], all.slice(1));
    for (const p of all.flat()) pos.push(p.x, y, p.y);
    const up = ringArea(w.rings[0]) > 0;
    for (const [a, b, c] of tris) idx.push(base + a, base + (up ? c : b), base + (up ? b : c));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute(
    'normal',
    new THREE.Float32BufferAttribute(
      pos.map((_, i) => (i % 3 === 1 ? 1 : 0)),
      3,
    ),
  );
  g.setIndex(idx);
  const mat = waterMaterial();
  mat.side = THREE.DoubleSide;
  const m = new THREE.Mesh(g, mat);
  scene.add(m);
  return m;
}
