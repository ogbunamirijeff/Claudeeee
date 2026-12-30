/** Trees, street lamps and traffic signals: thousands of objects from a handful of instanced meshes. */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { City } from './data';
import type { BuildingIndex } from './buildings';
import type { HeightField } from './heightfield';
import { U, barkMaterial, foliageMaterial, plain } from './materials';
import { hasKerb, type Network } from './network';
import { PRESETS, isDowntown, isUrban, neighborhood } from './places';
import {
  type Culled,
  GeoBuf,
  SpatialHash,
  Tiles,
  inRings,
  ringArea,
  ringBounds,
  rng,
} from './util';

type Tree = { x: number; y: number; z: number; s: number; h: number; r: number };

/** Clusters of small leaves on a transparent card. */
function leafTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  // Opaque-ish green under zero alpha avoids pale fringes in the mipmaps.
  g.fillStyle = 'rgba(70,92,38,0.004)';
  g.fillRect(0, 0, 256, 256);
  const r = rng(5);
  for (let i = 0; i < 520; i++) {
    const a = r() * Math.PI * 2;
    const d = Math.sqrt(r()) * 112 * (0.72 + 0.28 * Math.sin(a * 5));
    const v = 0.6 + r() * 0.6;
    g.fillStyle = `rgb(${(88 * v) | 0},${(112 * v) | 0},${(44 * v) | 0})`;
    g.save();
    g.translate(128 + Math.cos(a) * d, 128 + Math.sin(a) * d);
    g.rotate(r() * 6.3);
    g.beginPath();
    g.ellipse(0, 0, 9 + r() * 5, 3.4 + r() * 2, 0, 0, 6.3);
    g.fill();
    g.restore();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Live-oak canopy: cards spread through a wide, flat-bottomed dome. Unit height is about 1, radius about 0.9. */
function canopy(cards: number, size: number, seed: number): THREE.BufferGeometry {
  const g = new GeoBuf();
  const r = rng(seed);
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const v = new THREE.Vector3();
  for (let i = 0; i < cards; i++) {
    const a = i * 2.39996 + r() * 0.5;
    const f = Math.sqrt((i + 0.5) / cards);
    const lift = Math.sqrt(Math.max(0, 1 - f * f));
    const shell = 0.55 + 0.45 * r();
    const px = Math.cos(a) * f * 0.78;
    const pz = Math.sin(a) * f * 0.78;
    const py = 0.44 + lift * 0.42 * shell + (r() - 0.5) * 0.1;
    e.set(r() * 3.1, r() * 6.3, r() * 3.1);
    q.setFromEuler(e);
    const s = size * (0.75 + r() * 0.5);
    const n = new THREE.Vector3(px, (py - 0.38) * 1.5, pz).normalize();
    const ao = Math.min(1, 0.25 + (0.55 * (py - 0.35)) / 0.5 + 0.35 * f);
    const id = (
      [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ] as const
    ).map(([cx, cy]) => {
      v.set(cx * s, cy * s, 0).applyQuaternion(q);
      return g.v(px + v.x, py + v.y * 0.7, pz + v.z, n.x, n.y, n.z, (cx + 1) / 2, (cy + 1) / 2, [
        ao,
        0,
        0,
        0,
      ]);
    });
    g.quad(id[0], id[1], id[2], id[3]);
  }
  return g.build();
}

function limb(
  a: THREE.Vector3,
  b: THREE.Vector3,
  r0: number,
  r1: number,
  seg: number,
): THREE.BufferGeometry {
  const len = a.distanceTo(b);
  const c = new THREE.CylinderGeometry(r1, r0, len, seg, 1, true);
  c.translate(0, len / 2, 0);
  c.applyQuaternion(
    new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      b.clone().sub(a).normalize(),
    ),
  );
  c.translate(a.x, a.y, a.z);
  return c;
}
function trunk(branches: number, seg: number): THREE.BufferGeometry {
  const parts = [
    limb(new THREE.Vector3(0, -0.05, 0), new THREE.Vector3(0.01, 0.3, 0), 0.055, 0.04, seg),
  ];
  for (let i = 0; i < branches; i++) {
    const a = (i / branches) * 6.283 + 0.4;
    const k = 0.3 + (i % 2) * 0.12;
    const mid = new THREE.Vector3(Math.cos(a) * 0.2, 0.42, Math.sin(a) * 0.2);
    parts.push(
      limb(
        new THREE.Vector3(0.01, 0.22 + (i % 3) * 0.03, 0),
        mid,
        0.032,
        0.022,
        Math.max(4, seg - 3),
      ),
    );
    parts.push(
      limb(
        mid,
        new THREE.Vector3(
          Math.cos(a + 0.3) * (0.3 + k * 0.6),
          0.56 + (i % 2) * 0.1,
          Math.sin(a + 0.3) * (0.3 + k * 0.6),
        ),
        0.022,
        0.009,
        4,
      ),
    );
  }
  return mergeGeometries(parts);
}

export class Forest {
  readonly trees: Tree[] = [];
  private readonly hash = new SpatialHash(12);
  private readonly wide = new SpatialHash(80);
  private near!: { leaf: THREE.InstancedMesh; bark: THREE.InstancedMesh };
  private last = new THREE.Vector2(1e9, 1e9);
  static readonly NEAR = 95;

  constructor(
    private readonly city: City,
    private readonly hf: HeightField,
    private readonly net: Network,
    private readonly index: BuildingIndex,
  ) {}

  private tryAdd(x: number, z: number, h: number, spread: number, mapped = false): boolean {
    const b = this.city.bounds;
    if (x < b.x0 || x > b.x1 || z < b.z0 || z > b.z1) return false;
    for (const i of this.hash.at(x, z)) {
      const t = this.trees[i];
      if (Math.hypot(t.x - x, t.z - z) < (mapped ? 2 : 4.6)) return false;
    }
    if (this.hf.isWet(x, z) || this.index.near(x, z, mapped ? 0.3 : 2.6)) return false;
    // Keep the skyline visible from the starting point.
    const [ox, oz] = PRESETS[0].at;
    const vx = PRESETS[0].look[0] - ox;
    const vz = PRESETS[0].look[1] - oz;
    const vl = Math.hypot(vx, vz);
    const along = ((x - ox) * vx + (z - oz) * vz) / vl;
    if (
      along > -5 &&
      along < 330 &&
      Math.abs((x - ox) * vz - (z - oz) * vx) / vl < 7 + along * 0.13
    )
      return false;
    const p = { d: 0, y: 0, t: 0 };
    for (const i of this.net.stripsAt(x, z)) {
      const s = this.net.strips[i];
      if (s.surface === 'sidewalk' && mapped) continue;
      (this.net.constructor as typeof Network).probe(s, x, z, p);
      if (p.d < (s.surface === 'sidewalk' ? 0.1 : 0.9)) return false;
      // Crowns must not grow through elevated decks.
      if (p.y > this.hf.at(x, z) + 2.5 && p.d < spread * 0.55) return false;
    }
    const i = this.trees.length;
    this.trees.push({
      x,
      y: this.hf.at(x, z),
      z,
      s: spread,
      h,
      r: (x * 12.9898 + z * 78.233) % 6.283,
    });
    this.hash.insert(i, x - 5, z - 5, x + 5, z + 5);
    this.wide.insert(i, x, z, x, z);
    return true;
  }

  plant() {
    const { city, hf, net } = this;
    const r = rng(1836);
    const size = (): [number, number] => {
      const h = 7.5 + r() * 5.5;
      return [h, h * (0.85 + r() * 0.35)];
    };
    for (const [x, z] of city.trees) this.tryAdd(x, z, ...size(), true);
    for (const row of city.treeRows)
      for (let i = 1; i < row.length; i++) {
        const len = Math.hypot(row[i][0] - row[i - 1][0], row[i][1] - row[i - 1][1]);
        for (let d = 0; d < len; d += 9)
          this.tryAdd(
            row[i - 1][0] + ((row[i][0] - row[i - 1][0]) * d) / len,
            row[i - 1][1] + ((row[i][1] - row[i - 1][1]) * d) / len,
            ...size(),
            true,
          );
      }
    // Parks and woods. Mapped fields and pitches stay open.
    const open = city.areas.filter(
      (a) => a.kind === 'pitch' || a.kind === 'sand' || a.kind === 'parking',
    );
    const openHash = new SpatialHash(60);
    open.forEach((a, i) => {
      const b = ringBounds(a.rings[0]);
      openHash.insert(i, b.x0, b.z0, b.x1, b.z1);
    });
    const isOpen = (x: number, z: number) =>
      openHash.at(x, z).some((i) => inRings(x, z, open[i].rings));
    for (const a of city.areas) {
      if (a.kind !== 'wood' && !a.park) continue;
      const area = Math.abs(ringArea(a.rings[0]));
      const b = ringBounds(a.rings[0]);
      const n = Math.min(3500, Math.round(area / (a.kind === 'wood' ? 75 : 420)));
      const box = (b.x1 - b.x0) * (b.z1 - b.z0);
      for (let i = 0; i < (n * box) / area; i++) {
        const x = b.x0 + r() * (b.x1 - b.x0);
        const z = b.z0 + r() * (b.z1 - b.z0);
        // Clumped, leaving lawns between groves.
        if (
          a.kind !== 'wood' &&
          Math.sin(x * 0.021 + 1) * Math.cos(z * 0.024) + Math.sin(x * 0.05 + z * 0.043) * 0.5 <
            -0.1
        )
          continue;
        if (inRings(x, z, a.rings) && !isOpen(x, z)) this.tryAdd(x, z, ...size());
      }
    }
    // Bayou banks. Skyline Lawn at Eleanor Tinsley Park is kept clear for the view.
    for (let k = 0; k < hf.river.length; k++) {
      const d = hf.river[k];
      if (d < 5 || d > 46 || r() > (d < 22 ? 0.055 : 0.035)) continue;
      const x = hf.x0 + (k % hf.nx) * hf.cell + (r() - 0.5) * 4;
      const z = hf.z0 + Math.floor(k / hf.nx) * hf.cell + (r() - 0.5) * 4;
      if (x > 150 && x < 640 && z > -460 && z < -240 && r() < 0.86) continue;
      this.tryAdd(x, z, ...size());
    }
    // Street oaks: dense in Montrose and the Museum District, sparse Downtown.
    for (const road of net.roads) {
      if (!hasKerb(road.c) || road.bridge || road.c === 'primary') continue;
      for (let i = 1; i < road.nodes.length; i++) {
        const [a, b] = [road.nodes[i - 1], road.nodes[i]];
        const dx = net.x[b] - net.x[a];
        const dz = net.z[b] - net.z[a];
        const len = Math.hypot(dx, dz);
        const mx = (net.x[a] + net.x[b]) / 2;
        const mz = (net.z[a] + net.z[b]) / 2;
        if (net.y[a] > 0.3) continue;
        const dt = isDowntown(mx, mz);
        const hood = neighborhood(mx, mz);
        const chance = dt
          ? 0.3
          : isUrban(mx, mz)
            ? 0.32
            : /Montrose|Museum|River Oaks|Hermann|Rice/.test(hood)
              ? 0.62
              : 0.4;
        for (let d = 7; d < len - 5; d += dt ? 11 : 13)
          for (const side of [-1, 1]) {
            if (r() > chance) continue;
            const o = (road.w / 2 + (dt ? 4.3 : 3.2) + r() * 1.2) * side;
            const h = dt ? 6 + r() * 2 : 8 + r() * 6;
            this.tryAdd(
              net.x[a] + (dx * d) / len - (dz / len) * o,
              net.z[a] + (dz * d) / len + (dx / len) * o,
              h,
              h * (dt ? 0.6 : 0.95),
            );
          }
      }
    }
  }

  build(scene: THREE.Object3D, culled: Culled[]) {
    const tex = leafTexture();
    const farLeaf = canopy(20, 0.36, 3);
    const farBark = limb(
      new THREE.Vector3(0, -0.05, 0),
      new THREE.Vector3(0, 0.5, 0),
      0.055,
      0.03,
      5,
    );
    const lm = foliageMaterial(tex, true);
    const bm = barkMaterial(true);
    const tiles = new Tiles(420, () => [] as Tree[]);
    for (const t of this.trees) tiles.at(t.x, t.z).push(t);
    const m = new THREE.Matrix4();
    for (const t of tiles.map.values()) {
      const leaf = new THREE.InstancedMesh(farLeaf, lm, t.item.length);
      const bark = new THREE.InstancedMesh(farBark, bm, t.item.length);
      t.item.forEach((tr, i) => {
        this.matrix(tr, m);
        leaf.setMatrixAt(i, m);
        bark.setMatrixAt(i, m);
      });
      leaf.computeBoundingSphere();
      bark.computeBoundingSphere();
      leaf.receiveShadow = true;
      scene.add(leaf, bark);
      culled.push(
        { obj: leaf, x: t.x, z: t.z, range: 1900 },
        { obj: bark, x: t.x, z: t.z, range: 600 },
      );
    }
    const MAX = 700;
    const leaf = new THREE.InstancedMesh(canopy(120, 0.2, 9), foliageMaterial(tex, false), MAX);
    const bark = new THREE.InstancedMesh(trunk(6, 9), barkMaterial(false), MAX);
    // Alpha-tested leaves need the texture in the shadow pass too.
    leaf.customDepthMaterial = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      map: tex,
      alphaTest: 0.42,
    });
    for (const o of [leaf, bark]) {
      o.castShadow = o.receiveShadow = true;
      o.frustumCulled = false;
      o.count = 0;
      scene.add(o);
    }
    this.near = { leaf, bark };
  }
  private matrix(t: Tree, m: THREE.Matrix4) {
    m.makeRotationY(t.r)
      .scale(new THREE.Vector3(t.s, t.h, t.s))
      .setPosition(t.x, t.y, t.z);
  }

  /** Swap detailed trees in around the rider. */
  update(x: number, z: number) {
    if (Math.hypot(this.last.x - x, this.last.y - z) < 12) return;
    this.last.set(x, z);
    const R = Forest.NEAR;
    const m = new THREE.Matrix4();
    let n = 0;
    const max = this.near.leaf.instanceMatrix.count;
    const seen = new Set<number>();
    for (let dx = -2; dx <= 2; dx++)
      for (let dz = -2; dz <= 2; dz++)
        for (const i of this.wide.at(x + dx * 80, z + dz * 80)) {
          const t = this.trees[i];
          if (seen.has(i) || n >= max || Math.hypot(t.x - x, t.z - z) >= R) continue;
          seen.add(i);
          this.matrix(t, m);
          this.near.leaf.setMatrixAt(n, m);
          this.near.bark.setMatrixAt(n++, m);
        }
    this.near.leaf.count = this.near.bark.count = n;
    this.near.leaf.instanceMatrix.needsUpdate = this.near.bark.instanceMatrix.needsUpdate = true;
    U.uLod.value.set(x, R, z);
  }

  /** Trunk collision: returns the tree within `r`, if any. */
  hit(x: number, z: number, r: number): Tree | null {
    for (const i of this.hash.at(x, z)) {
      const t = this.trees[i];
      if (Math.hypot(t.x - x, t.z - z) < r + t.s * 0.045) return t;
    }
    return null;
  }
}

function lampGeometry() {
  const post = mergeGeometries(
    [
      new THREE.CylinderGeometry(0.07, 0.11, 7.6, 7).translate(0, 3.8, 0),
      new THREE.CylinderGeometry(0.17, 0.2, 0.5, 7).translate(0, 0.25, 0),
      new THREE.CylinderGeometry(0.045, 0.06, 1.9, 5)
        .rotateZ(-Math.PI / 2 + 0.16)
        .translate(0.9, 7.55, 0),
      new THREE.BoxGeometry(0.75, 0.12, 0.3).translate(1.85, 7.66, 0),
    ].map((g) => g.toNonIndexed()),
  );
  const head = new THREE.BoxGeometry(0.6, 0.04, 0.24).translate(1.85, 7.59, 0);
  return { post, head };
}
function trailLampGeometry() {
  const post = mergeGeometries(
    [
      new THREE.CylinderGeometry(0.045, 0.07, 3.7, 7).translate(0, 1.85, 0),
      new THREE.CylinderGeometry(0.2, 0.06, 0.12, 9).translate(0, 4.12, 0),
    ].map((g) => g.toNonIndexed()),
  );
  const head = new THREE.CylinderGeometry(0.13, 0.1, 0.36, 9).translate(0, 3.88, 0);
  return { post, head };
}

export function buildLamps(
  city: City,
  hf: HeightField,
  net: Network,
  index: BuildingIndex,
  scene: THREE.Object3D,
  culled: Culled[],
) {
  type Lamp = { x: number; z: number; y: number; a: number; trail: boolean };
  const lamps: Lamp[] = [];
  const hash = new SpatialHash(20);
  const add = (x: number, z: number, a: number, trail: boolean, gap: number) => {
    for (const i of hash.at(x, z)) if (Math.hypot(lamps[i].x - x, lamps[i].z - z) < gap) return;
    if (hf.isWet(x, z) || index.near(x, z, 0.5) || net.covered(x, z, hf.at(x, z), 0.15, -5)) return;
    hash.insert(lamps.length, x - gap, z - gap, x + gap, z + gap);
    lamps.push({ x, z, y: hf.at(x, z), a, trail });
  };
  for (const [x, z] of city.lamps) {
    const near = net.nearestLocal(x, z);
    add(x, z, near ? Math.atan2(-(near.z - z), near.x - x) : 0, near?.trail ?? false, 6);
  }
  let run = 0;
  for (const r of net.roads) {
    const trail = r.c === 'cycleway';
    const big = r.c === 'primary' || r.c === 'secondary' || r.c === 'tertiary';
    if ((!trail && !big && r.c !== 'residential') || r.bridge) continue;
    const every = trail ? 30 : big ? 42 : 75;
    let side = 1;
    for (let i = 1; i < r.nodes.length; i++) {
      const [a, b] = [r.nodes[i - 1], r.nodes[i]];
      const dx = net.x[b] - net.x[a];
      const dz = net.z[b] - net.z[a];
      const len = Math.hypot(dx, dz);
      for (; run < len; run += every) {
        const o = (r.w / 2 + (trail ? 0.9 : 0.75)) * side;
        const x = net.x[a] + (dx * run) / len - (dz / len) * o;
        const z = net.z[a] + (dz * run) / len + (dx / len) * o;
        // Arm reaches back over the carriageway.
        add(x, z, Math.atan2(-(-dx * side), dz * side), trail, trail ? 14 : 20);
        if (!trail) side = -side;
      }
      run -= len;
    }
    run = Math.max(0, run % every);
  }
  const dark = plain({ color: 0x35383a, roughness: 0.55, metalness: 0.5 });
  const warm = new THREE.MeshBasicMaterial({ color: new THREE.Color(3.2, 2.3, 1.25) });
  const cool = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 2.2, 3.2) });
  for (const kind of [false, true]) {
    const geo = kind ? trailLampGeometry() : lampGeometry();
    const tiles = new Tiles(420, () => [] as Lamp[]);
    for (const l of lamps) if (l.trail === kind) tiles.at(l.x, l.z).push(l);
    for (const t of tiles.map.values()) {
      const m = new THREE.Matrix4();
      for (const [g, mat] of [
        [geo.post, dark],
        [geo.head, kind ? cool : warm],
      ] as const) {
        const im = new THREE.InstancedMesh(g, mat, t.item.length);
        t.item.forEach((l, i) =>
          im.setMatrixAt(i, m.makeRotationY(l.a).setPosition(l.x, l.y, l.z)),
        );
        im.computeBoundingSphere();
        im.castShadow = mat === dark;
        scene.add(im);
        culled.push({ obj: im, x: t.x, z: t.z, range: 750 });
      }
    }
  }
  return { count: lamps.length, warm, cool };
}

/** Mast-arm signals: one per mapped signal node, on the far-right corner for approaching traffic. */
export function buildSignals(
  city: City,
  hf: HeightField,
  net: Network,
  index: BuildingIndex,
  scene: THREE.Object3D,
  culled: Culled[],
) {
  const mast = mergeGeometries(
    [
      new THREE.CylinderGeometry(0.1, 0.14, 6.4, 8).translate(0, 3.2, 0),
      new THREE.CylinderGeometry(0.05, 0.08, 5.6, 6).rotateZ(Math.PI / 2).translate(-2.8, 6.1, 0),
      new THREE.BoxGeometry(0.36, 1.05, 0.26).translate(-3.2, 5.75, 0.1),
      new THREE.BoxGeometry(0.36, 1.05, 0.26).translate(-5.3, 5.75, 0.1),
    ].map((g) => g.toNonIndexed()),
  );
  const lens = (y: number) =>
    mergeGeometries(
      [-3.2, -5.3].map((x) => new THREE.CircleGeometry(0.12, 10).translate(x, y, 0.24)),
    );
  const placed: { x: number; z: number; a: number }[] = [];
  for (const [x, z] of city.signals) {
    const n = net.nearestLocal(x, z);
    if (!n || n.trail) continue;
    // Right-hand kerb looking along the road direction.
    const rx = -n.dz;
    const rz = n.dx;
    const o = n.hw + 1.2;
    const px = n.x + rx * o + n.dx * 3;
    const pz = n.z + rz * o + n.dz * 3;
    if (index.near(px, pz, 0.4) || net.covered(px, pz, 0, 0.1, -5, false) || hf.at(px, pz) < -0.5)
      continue;
    if (placed.some((p) => Math.abs(p.x - px) < 7 && Math.abs(p.z - pz) < 7)) continue;
    placed.push({ x: px, z: pz, a: Math.atan2(-rz, rx) });
  }
  const body = plain({ color: 0x2c2f2f, roughness: 0.6, metalness: 0.3 });
  const mats = [
    new THREE.Color(4, 0.25, 0.12),
    new THREE.Color(3.4, 2, 0.2),
    new THREE.Color(0.2, 3.4, 1.4),
  ].map((c) => new THREE.MeshBasicMaterial({ color: c }));
  const tiles = new Tiles(420, () => [] as typeof placed);
  for (const p of placed) tiles.at(p.x, p.z).push(p);
  const m = new THREE.Matrix4();
  for (const t of tiles.map.values()) {
    const put = (g: THREE.BufferGeometry, mat: THREE.Material, list: typeof placed) => {
      if (!list.length) return;
      const im = new THREE.InstancedMesh(g, mat, list.length);
      list.forEach((p, i) => im.setMatrixAt(i, m.makeRotationY(p.a).setPosition(p.x, 0, p.z)));
      im.computeBoundingSphere();
      im.castShadow = mat === body;
      scene.add(im);
      culled.push({ obj: im, x: t.x, z: t.z, range: 650 });
    };
    put(mast, body, t.item);
    // Fixed aspect by road axis: one direction holds green while the cross street holds red.
    const green = t.item.filter((p) => Math.abs(Math.cos(p.a + 0.6)) > 0.707);
    put(lens(5.4), mats[2], green);
    put(
      lens(6.1),
      mats[0],
      t.item.filter((p) => !green.includes(p)),
    );
  }
  return placed.length;
}
