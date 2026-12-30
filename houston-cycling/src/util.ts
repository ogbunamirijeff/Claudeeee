import * as THREE from 'three';
import type { Bounds, Pt } from './data';

export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smooth = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
/** Frame-rate independent exponential approach. */
export const damp = (a: number, b: number, rate: number, dt: number) =>
  lerp(b, a, Math.exp(-rate * dt));

/** Small deterministic RNG so the city is identical on every load. */
export function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function inRing(x: number, z: number, ring: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
export const inRings = (x: number, z: number, rings: Pt[][]) =>
  rings.reduce((v, r) => (inRing(x, z, r) ? !v : v), false);

export function ringArea(ring: Pt[]): number {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++)
    a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  return a / 2;
}
export function ringBounds(ring: Pt[]): Bounds {
  const b = { x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity };
  for (const [x, z] of ring) {
    b.x0 = Math.min(b.x0, x);
    b.x1 = Math.max(b.x1, x);
    b.z0 = Math.min(b.z0, z);
    b.z1 = Math.max(b.z1, z);
  }
  return b;
}
export function centroid(ring: Pt[]): Pt {
  let x = 0;
  let z = 0;
  for (const p of ring) {
    x += p[0];
    z += p[1];
  }
  return [x / ring.length, z / ring.length];
}

/** Uniform-grid index from integer ids to world cells. */
export class SpatialHash {
  private readonly cells = new Map<number, number[]>();
  constructor(private readonly size: number) {}
  private static key(i: number, j: number) {
    return (i + 4096) * 16384 + (j + 4096);
  }
  insert(id: number, x0: number, z0: number, x1: number, z1: number) {
    const s = this.size;
    for (let i = Math.floor(x0 / s); i <= Math.floor(x1 / s); i++)
      for (let j = Math.floor(z0 / s); j <= Math.floor(z1 / s); j++) {
        const k = SpatialHash.key(i, j);
        const c = this.cells.get(k);
        if (c) c.push(id);
        else this.cells.set(k, [id]);
      }
  }
  at(x: number, z: number): readonly number[] {
    return (
      this.cells.get(SpatialHash.key(Math.floor(x / this.size), Math.floor(z / this.size))) ?? EMPTY
    );
  }
}
const EMPTY: readonly number[] = [];

/** Growable indexed geometry with a 4-component `aux` attribute consumed by the custom shaders. */
export class GeoBuf {
  pos: number[] = [];
  nor: number[] = [];
  uv: number[] = [];
  aux: number[] = [];
  col: number[] = [];
  idx: number[] = [];
  get count() {
    return this.pos.length / 3;
  }
  v(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    u: number,
    v: number,
    aux: readonly number[],
    c?: THREE.Color,
  ): number {
    this.pos.push(x, y, z);
    this.nor.push(nx, ny, nz);
    this.uv.push(u, v);
    this.aux.push(aux[0], aux[1], aux[2], aux[3]);
    if (c) this.col.push(c.r, c.g, c.b);
    return this.count - 1;
  }
  tri(a: number, b: number, c: number) {
    this.idx.push(a, b, c);
  }
  quad(a: number, b: number, c: number, d: number) {
    this.idx.push(a, b, c, a, c, d);
  }
  /** Quad a-b-c-d; the normal is derived so that counter-clockwise faces the viewer. */
  face(
    p: readonly (readonly [number, number, number])[],
    uvs: readonly (readonly [number, number])[],
    aux: readonly number[],
    c?: THREE.Color,
  ) {
    const [a, b, , d] = p;
    const ux = b[0] - a[0],
      uy = b[1] - a[1],
      uz = b[2] - a[2];
    const vx = d[0] - a[0],
      vy = d[1] - a[1],
      vz = d[2] - a[2];
    let nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    const i = p.map((q, k) => this.v(q[0], q[1], q[2], nx, ny, nz, uvs[k][0], uvs[k][1], aux, c));
    this.quad(i[0], i[1], i[2], i[3]);
  }
  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('aux', new THREE.Float32BufferAttribute(this.aux, 4));
    if (this.col.length) g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

/** One GeoBuf per map tile, so meshes can be frustum- and distance-culled. */
export class Tiles<T> {
  readonly map = new Map<string, { x: number; z: number; item: T }>();
  constructor(
    readonly size: number,
    private readonly make: () => T,
  ) {}
  at(x: number, z: number): T {
    const i = Math.floor(x / this.size);
    const j = Math.floor(z / this.size);
    const k = `${i},${j}`;
    let t = this.map.get(k);
    if (!t)
      this.map.set(
        k,
        (t = { x: (i + 0.5) * this.size, z: (j + 0.5) * this.size, item: this.make() }),
      );
    return t.item;
  }
}

/** Something hidden beyond `range` metres from the rider. */
export type Culled = { obj: THREE.Object3D; x: number; z: number; range: number };
