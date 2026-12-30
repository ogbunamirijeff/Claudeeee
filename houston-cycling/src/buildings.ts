/** Building meshes plus the collision index. Houses are instanced; everything else keeps its real footprint. */
import * as THREE from 'three';
import { BKind, type Building, type Pt } from './data';
import type { HeightField } from './heightfield';
import { facadeMaterial } from './materials';
import type { Network } from './network';
import { type Culled, GeoBuf, SpatialHash, Tiles, inRing, ringArea, ringBounds, rng } from './util';

const PALETTE: Record<number, number[]> = {
  [BKind.house]: [
    0xd8d2c4, 0xc9c3b2, 0xb9b7a7, 0xe4dfd3, 0xa8b0ad, 0xc4a98a, 0x9c5f48, 0xd9c9a3, 0x8fa3a6,
    0xefe9dc,
  ],
  [BKind.brick]: [0x9a5f45, 0xb58a68, 0xc7b8a0, 0xd6cfc0, 0x8d6a55, 0xb9b2a5, 0xa8583f, 0xcfc4ae],
  [BKind.apartment]: [0xcbbda5, 0xb7a58c, 0xd8d0c0, 0xa66d52, 0xbdb7ac, 0x9b9488, 0xc79b76],
  [BKind.office]: [0xc9c1b2, 0xb5a893, 0xd8d3c8, 0xa29a8e, 0x9d7f6b, 0xbfb7a8],
  [BKind.glass]: [0x8b9298, 0xa7a49b, 0x7d8890, 0xb5ada0, 0x8a7f73, 0x98a3a6],
  [BKind.parking]: [0xb7b1a5, 0xa9a49a, 0xc4beb1],
  [BKind.shed]: [0xb9bab5, 0xa7a9a5, 0xc8c2b4, 0x94a0a3],
  [BKind.canopy]: [0xcfcac0, 0xb8b4ab],
};

const roofAux = (kind: number, seed: number, h: number) => [kind, seed, h, 1];

/** Walls and flat roof for one footprint. */
export function extrude(
  g: GeoBuf,
  ring: Pt[],
  y0: number,
  y1: number,
  kind: number,
  seed: number,
  color: THREE.Color,
  opts: { roof?: boolean; foot?: number } = {},
) {
  const foot = opts.foot ?? y0;
  const pts = ringArea(ring) > 0 ? ring : [...ring].reverse();
  // Whole 1/997 steps survive interpolation, so per-window hashes stay stable.
  seed = Math.round(seed * 997) / 997;
  const aux = [kind, seed, y1 - y0, 0];
  let u = 0;
  for (let i = 0; i < pts.length; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[(i + 1) % pts.length];
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 0.05) continue;
    g.face(
      [
        [bx, foot, bz],
        [ax, foot, az],
        [ax, y1, az],
        [bx, y1, bz],
      ],
      [
        [u + len, foot - y0],
        [u, foot - y0],
        [u, y1 - y0],
        [u + len, y1 - y0],
      ],
      aux,
      color,
    );
    u += len;
  }
  if (opts.roof === false) return;
  const v2 = pts.map(([x, z]) => new THREE.Vector2(x, z));
  const base = g.count;
  const ra = roofAux(kind, seed, y1 - y0);
  for (const [x, z] of pts) g.v(x, y1, z, 0, 1, 0, x, z, ra, color);
  for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(v2, []))
    g.tri(base + a, base + c, base + b);
}

/** Minimum-area bounding rectangle. */
function obb(ring: Pt[]) {
  let best = { a: Infinity, cx: 0, cz: 0, w: 0, d: 0, rot: 0 };
  for (let i = 0; i < ring.length; i++) {
    const [ax, az] = ring[i];
    const [bx, bz] = ring[(i + 1) % ring.length];
    const l = Math.hypot(bx - ax, bz - az);
    if (l < 0.5) continue;
    const c = (bx - ax) / l;
    const s = (bz - az) / l;
    let u0 = Infinity,
      u1 = -Infinity,
      v0 = Infinity,
      v1 = -Infinity;
    for (const [x, z] of ring) {
      const u = x * c + z * s;
      const v = -x * s + z * c;
      u0 = Math.min(u0, u);
      u1 = Math.max(u1, u);
      v0 = Math.min(v0, v);
      v1 = Math.max(v1, v);
    }
    const a = (u1 - u0) * (v1 - v0);
    if (a < best.a) {
      const u = (u0 + u1) / 2;
      const v = (v0 + v1) / 2;
      best = {
        a,
        cx: u * c - v * s,
        cz: u * s + v * c,
        w: u1 - u0,
        d: v1 - v0,
        rot: Math.atan2(s, c),
      };
    }
  }
  return best;
}

/** Unit house: walls to 0.64, gable ridge along x at 1, slight eaves. */
function houseGeometry(): THREE.BufferGeometry {
  const g = new GeoBuf();
  const W = 0.64;
  const wall = [BKind.house, 0, 1, 0];
  const side = [BKind.house, 1, 1, 0];
  const roof = [BKind.house, 0, 1, 2];
  const y0 = -0.12;
  g.face(
    [
      [-0.5, y0, 0.5],
      [0.5, y0, 0.5],
      [0.5, W, 0.5],
      [-0.5, W, 0.5],
    ],
    [
      [0, y0],
      [1, y0],
      [1, W],
      [0, W],
    ],
    wall,
  );
  g.face(
    [
      [0.5, y0, -0.5],
      [-0.5, y0, -0.5],
      [-0.5, W, -0.5],
      [0.5, W, -0.5],
    ],
    [
      [0, y0],
      [1, y0],
      [1, W],
      [0, W],
    ],
    wall,
  );
  g.face(
    [
      [0.5, y0, 0.5],
      [0.5, y0, -0.5],
      [0.5, W, -0.5],
      [0.5, W, 0.5],
    ],
    [
      [0, y0],
      [1, y0],
      [1, W],
      [0, W],
    ],
    side,
  );
  g.face(
    [
      [-0.5, y0, -0.5],
      [-0.5, y0, 0.5],
      [-0.5, W, 0.5],
      [-0.5, W, -0.5],
    ],
    [
      [0, y0],
      [1, y0],
      [1, W],
      [0, W],
    ],
    side,
  );
  for (const s of [1, -1]) {
    const a = g.v(0.5 * s, W, 0.5 * s, s, 0, 0, 0, W, side);
    const b = g.v(0.5 * s, W, -0.5 * s, s, 0, 0, 1, W, side);
    const c = g.v(0.5 * s, 1, 0, s, 0, 0, 0.5, W + 0.01, side);
    g.tri(a, b, c);
  }
  const ex = 0.535,
    ez = 0.56,
    ey = W - 0.045;
  g.face(
    [
      [-ex, ey, ez],
      [ex, ey, ez],
      [ex, 1, 0],
      [-ex, 1, 0],
    ],
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
    roof,
  );
  g.face(
    [
      [ex, ey, -ez],
      [-ex, ey, -ez],
      [-ex, 1, 0],
      [ex, 1, 0],
    ],
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
    roof,
  );
  return g.build();
}

export class BuildingIndex {
  readonly list: { ring: Pt[]; y0: number; y1: number }[] = [];
  private readonly hash = new SpatialHash(24);
  add(ring: Pt[], y0: number, y1: number) {
    const b = ringBounds(ring);
    this.hash.insert(this.list.length, b.x0 - 1, b.z0 - 1, b.x1 + 1, b.z1 + 1);
    this.list.push({ ring, y0, y1 });
  }
  at(x: number, z: number) {
    return this.hash.at(x, z);
  }
  inside(x: number, z: number, y = 1): boolean {
    for (const i of this.hash.at(x, z)) {
      const b = this.list[i];
      if (y >= b.y0 && y < b.y1 && inRing(x, z, b.ring)) return true;
    }
    return false;
  }
  /** Within `pad` metres of any building wall, or inside one. */
  near(x: number, z: number, pad: number): boolean {
    for (const [dx, dz] of [
      [0, 0],
      [pad, 0],
      [-pad, 0],
      [0, pad],
      [0, -pad],
    ])
      if (this.inside(x + dx, z + dz)) return true;
    return false;
  }
}

/** Buildings mapped across a street or bike trail get an open passage instead of blocking it. */
export function openPassages(list: Building[], net: Network) {
  const hash = new SpatialHash(24);
  list.forEach((b, i) => {
    const r = ringBounds(b.ring);
    hash.insert(i, r.x0, r.z0, r.x1, r.z1);
  });
  for (const r of net.roads) {
    if (/path|crosswalk|service|rail/.test(r.c)) continue;
    for (let i = 1; i < r.nodes.length; i++) {
      const [a, b] = [r.nodes[i - 1], r.nodes[i]];
      const n = Math.ceil(Math.hypot(net.x[b] - net.x[a], net.z[b] - net.z[a]) / 2);
      for (let k = 0; k <= n; k++) {
        const x = net.x[a] + ((net.x[b] - net.x[a]) * k) / n;
        const z = net.z[a] + ((net.z[b] - net.z[a]) * k) / n;
        for (const id of hash.at(x, z)) {
          const t = list[id];
          if (t.kind === BKind.canopy || t.base > 4 || t.h < net.y[a] || !inRing(x, z, t.ring))
            continue;
          if (t.h > 8) t.base = 4.8;
          else t.kind = BKind.canopy;
        }
      }
    }
  }
}

export function buildBuildings(
  list: Building[],
  far: Building[],
  hf: HeightField,
  index: BuildingIndex,
  reserved: (x: number, z: number) => boolean,
  scene: THREE.Object3D,
  culled: Culled[],
) {
  const T = 420;
  const tiles = new Tiles(T, () => new GeoBuf());
  const houses = new Tiles(T, () => ({ m: [] as THREE.Matrix4[], c: [] as THREE.Color[] }));
  const rand = rng(77);
  const pick = (kind: number) =>
    new THREE.Color(PALETTE[kind][Math.floor(rand() * PALETTE[kind].length)]).multiplyScalar(
      0.72 + rand() * 0.2,
    );
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  let instanced = 0;
  for (const b of list) {
    let cx = 0,
      cz = 0,
      lo = 0;
    for (const [x, z] of b.ring) {
      cx += x;
      cz += z;
      lo = Math.min(lo, hf.at(x, z));
    }
    cx /= b.ring.length;
    cz /= b.ring.length;
    if (reserved(cx, cz)) continue;
    const color = pick(b.kind);
    if (b.kind === BKind.canopy) {
      extrude(
        tiles.at(cx, cz),
        b.ring,
        Math.max(2.9, b.h - 0.35),
        Math.max(3.25, b.h),
        BKind.shed,
        rand(),
        color,
      );
      continue;
    }
    index.add(b.ring, b.base > 2.4 ? b.base : -20, b.h);
    if (b.kind === BKind.house && b.base < 0.5) {
      const o = obb(b.ring);
      if (Math.abs(ringArea(b.ring)) / o.a > 0.62 && lo > -1.5) {
        // Ridge runs along the longer side.
        const turn = o.d > o.w;
        q.setFromAxisAngle(up, -o.rot + (turn ? Math.PI / 2 : 0));
        m.compose(
          new THREE.Vector3(o.cx, 0, o.cz),
          q,
          new THREE.Vector3(turn ? o.d : o.w, Math.max(3.4, b.h), turn ? o.w : o.d),
        );
        const h = houses.at(cx, cz);
        h.m.push(m.clone());
        h.c.push(color);
        instanced++;
        continue;
      }
    }
    extrude(tiles.at(cx, cz), b.ring, b.base, b.h, b.kind, rand(), color, {
      foot: b.base > 0.5 ? b.base : lo - 0.4,
    });
    // Rooftop plant on the larger blocks.
    if (b.h > 16 && b.kind !== BKind.parking) {
      const s = 0.42;
      const inner = b.ring.map(([x, z]): Pt => [cx + (x - cx) * s, cz + (z - cz) * s]);
      extrude(
        tiles.at(cx, cz),
        inner,
        b.h,
        b.h + 3 + b.h * 0.02,
        BKind.shed,
        rand(),
        color.clone().multiplyScalar(0.8),
      );
    }
  }
  const mat = facadeMaterial(false);
  for (const t of tiles.map.values()) {
    const mesh = new THREE.Mesh(t.item.build(), mat);
    mesh.castShadow = mesh.receiveShadow = true;
    scene.add(mesh);
    culled.push({ obj: mesh, x: t.x, z: t.z, range: 5200 });
  }
  const hg = houseGeometry();
  const hm = facadeMaterial(true);
  for (const t of houses.map.values()) {
    const im = new THREE.InstancedMesh(hg, hm, t.item.m.length);
    t.item.m.forEach((mm, i) => {
      im.setMatrixAt(i, mm);
      im.setColorAt(i, t.item.c[i]);
    });
    im.castShadow = im.receiveShadow = true;
    im.computeBoundingSphere();
    scene.add(im);
    culled.push({ obj: im, x: t.x, z: t.z, range: 2300 });
  }
  const fg = new GeoBuf();
  for (const b of far) {
    const c = b.ring[0];
    if (!reserved(c[0], c[1]))
      extrude(
        fg,
        b.ring,
        b.base,
        b.h,
        b.h > 70 ? BKind.glass : BKind.office,
        rand(),
        pick(BKind.glass),
      );
  }
  if (fg.count) scene.add(new THREE.Mesh(fg.build(), mat));
  return { instanced, total: list.length, material: mat };
}
