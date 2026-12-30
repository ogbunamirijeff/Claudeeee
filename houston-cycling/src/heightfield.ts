import type { Bounds, City, Pt } from './data';
import { clamp, lerp, ringBounds, smooth } from './util';

export const WATER_Y = -7;
export const LAKE_Y = -0.55;
const BANK = 50;

/** Bank profile: steep lip at the water, a gentle shelf where the trails run, then the rise to street level. */
function bankHeight(d: number): number {
  if (d <= 0) return -9;
  if (d < 9) return lerp(-7.6, -4.4, smooth(0, 9, d));
  if (d < 24) return lerp(-4.4, -3.5, (d - 9) / 15);
  return lerp(-3.5, 0, smooth(24, BANK, d));
}

/** Regular grid of ground heights. Houston is flat, so everything except the carved bayous and lakes is 0. */
export class HeightField {
  readonly cell = 4;
  readonly x0: number;
  readonly z0: number;
  readonly nx: number;
  readonly nz: number;
  readonly h: Float32Array;
  /** 1 where the grid point is inside open water. */
  readonly wet: Uint8Array;
  /** Metres to the nearest bayou edge, capped at BANK. */
  readonly river: Float32Array;

  constructor(readonly bounds: Bounds) {
    this.x0 = Math.floor((bounds.x0 - 56) / 96) * 96;
    this.z0 = Math.floor((bounds.z0 - 56) / 96) * 96;
    this.nx = Math.ceil((bounds.x1 + 56 - this.x0) / 96) * 24 + 1;
    this.nz = Math.ceil((bounds.z1 + 56 - this.z0) / 96) * 24 + 1;
    this.h = new Float32Array(this.nx * this.nz);
    this.wet = new Uint8Array(this.nx * this.nz);
    this.river = new Float32Array(this.nx * this.nz).fill(BANK);
  }

  at(x: number, z: number): number {
    const fx = (x - this.x0) / this.cell;
    const fz = (z - this.z0) / this.cell;
    if (fx < 0 || fz < 0 || fx >= this.nx - 1 || fz >= this.nz - 1) return 0;
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    const k = j * this.nx + i;
    const u = fx - i;
    const v = fz - j;
    const h = this.h;
    // Same diagonal as the rendered triangles, so wheels never sink or float.
    return u + v <= 1
      ? h[k] + (h[k + 1] - h[k]) * u + (h[k + this.nx] - h[k]) * v
      : h[k + this.nx + 1] +
          (h[k + this.nx] - h[k + this.nx + 1]) * (1 - u) +
          (h[k + 1] - h[k + this.nx + 1]) * (1 - v);
  }
  isWet(x: number, z: number): boolean {
    const i = Math.round((x - this.x0) / this.cell);
    const j = Math.round((z - this.z0) / this.cell);
    return i >= 0 && j >= 0 && i < this.nx && j < this.nz && this.wet[j * this.nx + i] === 1;
  }
  riverDist(x: number, z: number): number {
    const i = Math.round((x - this.x0) / this.cell);
    const j = Math.round((z - this.z0) / this.cell);
    return i >= 0 && j >= 0 && i < this.nx && j < this.nz ? this.river[j * this.nx + i] : BANK;
  }

  /** Visit grid points within `r` of a segment. */
  near(
    ax: number,
    az: number,
    bx: number,
    bz: number,
    r: number,
    fn: (k: number, d: number, t: number) => void,
  ) {
    const { cell, x0, z0, nx, nz } = this;
    const i0 = clamp(Math.ceil((Math.min(ax, bx) - r - x0) / cell), 0, nx - 1);
    const i1 = clamp(Math.floor((Math.max(ax, bx) + r - x0) / cell), 0, nx - 1);
    const j0 = clamp(Math.ceil((Math.min(az, bz) - r - z0) / cell), 0, nz - 1);
    const j1 = clamp(Math.floor((Math.max(az, bz) + r - z0) / cell), 0, nz - 1);
    const dx = bx - ax;
    const dz = bz - az;
    const len2 = dx * dx + dz * dz || 1e-9;
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const px = x0 + i * cell - ax;
        const pz = z0 + j * cell - az;
        const t = clamp((px * dx + pz * dz) / len2, 0, 1);
        const d = Math.hypot(px - dx * t, pz - dz * t);
        if (d <= r) fn(j * nx + i, d, t);
      }
  }

  private fill(rings: Pt[][], fn: (k: number) => void) {
    const b = ringBounds(rings[0]);
    const j0 = Math.max(0, Math.ceil((b.z0 - this.z0) / this.cell));
    const j1 = Math.min(this.nz - 1, Math.floor((b.z1 - this.z0) / this.cell));
    for (let j = j0; j <= j1; j++) {
      const z = this.z0 + j * this.cell;
      const xs: number[] = [];
      for (const r of rings)
        for (let a = 0, c = r.length - 1; a < r.length; c = a++)
          if (r[a][1] > z !== r[c][1] > z)
            xs.push(((r[c][0] - r[a][0]) * (z - r[a][1])) / (r[c][1] - r[a][1]) + r[a][0]);
      xs.sort((p, q) => p - q);
      for (let s = 0; s + 1 < xs.length; s += 2) {
        const i0 = Math.max(0, Math.ceil((xs[s] - this.x0) / this.cell));
        const i1 = Math.min(this.nx - 1, Math.floor((xs[s + 1] - this.x0) / this.cell));
        for (let i = i0; i <= i1; i++) fn(j * this.nx + i);
      }
    }
  }

  carve(city: City) {
    const lake = new Float32Array(this.h.length).fill(8);
    for (const w of city.water) {
      if (w.kind === 'pool') continue;
      const field = w.kind === 'river' ? this.river : lake;
      const reach = w.kind === 'river' ? BANK : 7;
      for (const r of w.rings)
        for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
          // Polygons are clipped at the map margin; that straight cut is not a bank.
          const cut =
            (Math.abs(r[i][0] - r[j][0]) < 0.2 &&
              (r[i][0] < this.bounds.x0 - 55 || r[i][0] > this.bounds.x1 + 55)) ||
            (Math.abs(r[i][1] - r[j][1]) < 0.2 &&
              (r[i][1] < this.bounds.z0 - 55 || r[i][1] > this.bounds.z1 + 55));
          if (!cut)
            this.near(
              r[j][0],
              r[j][1],
              r[i][0],
              r[i][1],
              reach,
              (k, d) => void (field[k] = Math.min(field[k], d)),
            );
        }
      this.fill(w.rings, (k) => {
        field[k] = -1;
        this.wet[k] = 1;
      });
    }
    for (let k = 0; k < this.h.length; k++) {
      if (this.river[k] < BANK) this.h[k] = bankHeight(this.river[k]);
      else if (lake[k] < 7) this.h[k] = lake[k] < 0 ? -1.6 : lerp(-0.75, 0, smooth(0, 7, lake[k]));
    }
  }
}
