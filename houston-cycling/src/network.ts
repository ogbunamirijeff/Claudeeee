/** Road graph: solves elevations for bridges, ramps and bank trails, then indexes surfaces for physics. */
import type { City, Pt, Road, RoadClass } from './data';
import { WATER_Y, type HeightField } from './heightfield';
import { SpatialHash, clamp, lerp, smooth } from './util';

const FOOT: ReadonlySet<RoadClass> = new Set(['cycleway', 'path', 'pedestrian', 'crosswalk']);
export const isFoot = (c: RoadClass) => FOOT.has(c);
/** Streets that get a kerb and pavement. */
export const hasKerb = (c: RoadClass) =>
  c === 'primary' ||
  c === 'secondary' ||
  c === 'tertiary' ||
  c === 'residential' ||
  c === 'unclassified' ||
  c === 'trunk';

/** Visual stacking order of coplanar ribbons, in metres. */
const LIFT: Record<RoadClass, number> = {
  path: 0.02,
  service: 0.025,
  pedestrian: 0.03,
  residential: 0.035,
  unclassified: 0.035,
  tertiary: 0.04,
  secondary: 0.045,
  primary: 0.05,
  trunk: 0.05,
  link: 0.05,
  motorway: 0.055,
  cycleway: 0.06,
  rail: 0.065,
  crosswalk: 0.07,
};

export const KERB = 0.14;
export type Surface = 'road' | 'trail' | 'sidewalk' | 'grass' | 'water';
export type NetRoad = Road & { nodes: number[]; foot: boolean; lift: number };
export type Strip = {
  ax: number;
  az: number;
  ay: number;
  bx: number;
  bz: number;
  by: number;
  hw: number;
  surface: Surface;
  road: number;
};
export type Wall = { ax: number; az: number; bx: number; bz: number; y0: number; y1: number };
export type Ground = { y: number; surface: Surface; road: number };

const key = (x: number, z: number) => (x + 100000) * 200000 + (z + 100000);

class Heap {
  private readonly k: number[] = [];
  private readonly v: number[] = [];
  get size() {
    return this.k.length;
  }
  push(pri: number, val: number) {
    let i = this.k.length;
    this.k.push(pri);
    this.v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.k[p] >= this.k[i]) break;
      this.swap(i, p);
      i = p;
    }
  }
  /** Highest priority first. */
  pop(): [number, number] {
    const top: [number, number] = [this.k[0], this.v[0]];
    const k = this.k.pop()!;
    const v = this.v.pop()!;
    if (this.k.length) {
      this.k[0] = k;
      this.v[0] = v;
      for (let i = 0; ;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < this.k.length && this.k[l] > this.k[m]) m = l;
        if (r < this.k.length && this.k[r] > this.k[m]) m = r;
        if (m === i) break;
        this.swap(i, m);
        i = m;
      }
    }
    return top;
  }
  private swap(a: number, b: number) {
    [this.k[a], this.k[b]] = [this.k[b], this.k[a]];
    [this.v[a], this.v[b]] = [this.v[b], this.v[a]];
  }
}

export class Network {
  readonly x: number[] = [];
  readonly z: number[] = [];
  readonly y: number[] = [];
  readonly roads: NetRoad[] = [];
  /** Per node: number of motor-road edges, and the widest half-width meeting there. */
  readonly degree: number[] = [];
  readonly reach: number[] = [];
  readonly strips: Strip[] = [];
  readonly walls: Wall[] = [];
  private readonly stripHash = new SpatialHash(24);
  private readonly wallHash = new SpatialHash(16);
  private readonly motor: boolean[] = [];

  constructor(
    city: City,
    private readonly hf: HeightField,
  ) {
    this.expand(city);
    this.elevate();
    this.stamp();
    for (let r = 0; r < this.roads.length; r++) {
      const road = this.roads[r];
      const n = road.nodes;
      for (let i = 1; i < n.length; i++)
        this.addStrip({
          ax: this.x[n[i - 1]],
          az: this.z[n[i - 1]],
          ay: this.y[n[i - 1]] + road.lift,
          bx: this.x[n[i]],
          bz: this.z[n[i]],
          by: this.y[n[i]] + road.lift,
          hw: road.w / 2,
          surface: road.foot ? 'trail' : 'road',
          road: r,
        });
    }
  }

  private node(ix: number, iz: number, ids: Map<number, number>) {
    const k = key(ix, iz);
    let i = ids.get(k);
    if (i === undefined) {
      ids.set(k, (i = this.x.length));
      this.x.push(ix / 10);
      this.z.push(iz / 10);
      this.y.push(0);
      this.degree.push(0);
      this.reach.push(0);
      this.motor.push(false);
    }
    return i;
  }

  private expand(city: City) {
    const ids = new Map<number, number>();
    for (const r of city.roads) {
      const foot = isFoot(r.c);
      const nodes: number[] = [];
      for (let i = 0; i < r.p.length; i++) {
        const [x, z] = r.p[i];
        if (i) {
          const [px, pz] = r.p[i - 1];
          const len = Math.hypot(x - px, z - pz) / 10;
          if (len < 0.05) continue;
          // Extra vertices only where the height can vary.
          const active =
            r.bridge || this.hf.riverDist((x + px) / 20, (z + pz) / 20) < 49 || len > 60;
          const parts = active ? Math.ceil(len / (r.bridge || len <= 60 ? 9 : 40)) : 1;
          for (let s = 1; s < parts; s++)
            nodes.push(
              this.node(
                Math.round(px + ((x - px) * s) / parts),
                Math.round(pz + ((z - pz) * s) / parts),
                ids,
              ),
            );
        }
        nodes.push(this.node(x, z, ids));
      }
      if (nodes.length < 2) continue;
      // Some mapped crossings lack a bridge tag; any run over the bayou becomes one.
      if (
        !r.bridge &&
        nodes.some(
          (k) => this.hf.isWet(this.x[k], this.z[k]) && this.hf.riverDist(this.x[k], this.z[k]) < 0,
        )
      ) {
        const over = nodes.map((k) => this.hf.riverDist(this.x[k], this.z[k]) < 3);
        const deck = nodes.map((_, i) => i > 0 && (over[i] || over[i - 1]));
        for (let i = 1, from = 0; i < nodes.length; i++)
          if (i === nodes.length - 1 || deck[i + 1] !== deck[i]) {
            this.push({ ...r, bridge: deck[i] }, nodes.slice(from, i + 1), foot);
            from = i;
          }
      } else this.push(r, nodes, foot);
    }
  }

  private push(r: Road, nodes: number[], foot: boolean) {
    if (!foot)
      nodes.forEach((n, i) => {
        this.motor[n] = true;
        this.degree[n] += r.c === 'rail' ? 0 : i === 0 || i === nodes.length - 1 ? 1 : 2;
        if (r.c !== 'rail') this.reach[n] = Math.max(this.reach[n], r.w / 2);
      });
    this.roads.push({ ...r, nodes, foot, lift: LIFT[r.c] });
  }

  private elevate() {
    const { x, z, y, motor, hf } = this;
    const n = x.length;
    const adj: { to: number; d: number; foot: boolean }[][] = Array.from({ length: n }, () => []);
    const onBridge = new Uint8Array(n);
    for (const r of this.roads)
      for (let i = 1; i < r.nodes.length; i++) {
        const [a, b] = [r.nodes[i - 1], r.nodes[i]];
        const d = Math.hypot(x[a] - x[b], z[a] - z[b]);
        adj[a].push({ to: b, d, foot: r.foot });
        adj[b].push({ to: a, d, foot: r.foot });
      }

    // Edges that a bridge might pass over.
    const edges: [number, number, number][] = [];
    const hash = new SpatialHash(40);
    this.roads.forEach((r, ri) => {
      for (let i = 1; i < r.nodes.length; i++) {
        const [a, b] = [r.nodes[i - 1], r.nodes[i]];
        hash.insert(
          edges.length,
          Math.min(x[a], x[b]),
          Math.min(z[a], z[b]),
          Math.max(x[a], x[b]),
          Math.max(z[a], z[b]),
        );
        edges.push([a, b, ri]);
      }
    });
    const hits = (a: number, b: number, c: number, d: number) => {
      if (a === c || a === d || b === c || b === d) return false;
      const o = (p: number, q: number, r: number) =>
        (x[q] - x[p]) * (z[r] - z[p]) - (z[q] - z[p]) * (x[r] - x[p]);
      return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
    };

    for (let i = 0; i < n; i++)
      y[i] = motor[i] ? 0 : hf.isWet(x[i], z[i]) ? -1.2 : hf.at(x[i], z[i]);

    const raise: [number, number][] = [];
    const dips: { node: number; road: number }[] = [];
    this.roads.forEach((r) => {
      if (!r.bridge) return;
      const level = Math.max(1, r.level);
      let overRoad = false;
      const under: { a: number; b: number; road: number }[] = [];
      for (let i = 1; i < r.nodes.length; i++) {
        const [a, b] = [r.nodes[i - 1], r.nodes[i]];
        const seen = new Set([
          ...hash.at(x[a], z[a]),
          ...hash.at((x[a] + x[b]) / 2, (z[a] + z[b]) / 2),
          ...hash.at(x[b], z[b]),
        ]);
        for (const e of seen) {
          const [c, d, ri] = edges[e];
          const o = this.roads[ri];
          if (
            (o.bridge ? Math.max(1, o.level) : Math.min(0, o.level)) >= level ||
            o.c === 'crosswalk' ||
            !hits(a, b, c, d)
          )
            continue;
          if (o.foot) under.push({ a: c, b: d, road: ri });
          else if (o.c !== 'service') overRoad = true;
        }
      }
      const lifted = r.c === 'motorway' || r.c === 'link' || overRoad;
      const top = lifted ? 5.8 * Math.min(3, level) : r.foot ? -0.4 : 0;
      for (const k of r.nodes) {
        onBridge[k] = 1;
        if (r.foot && motor[k]) continue;
        raise.push([Math.max(top, r.foot && !lifted ? hf.at(x[k], z[k]) : top), k]);
      }
      // A trail passing below a street-level deck dips so the rider has headroom.
      if (!lifted && !r.foot)
        for (const u of under)
          if (this.roads[u.road].c !== 'pedestrian')
            dips.push({ node: u.a, road: u.road }, { node: u.b, road: u.road });
    });

    const ease = (which: (i: number) => boolean, foot: boolean, times: number) => {
      for (let t = 0; t < times; t++)
        for (let i = 0; i < n; i++) {
          if (!which(i)) continue;
          let s = 0;
          let w = 0;
          for (const e of adj[i])
            if (e.foot === foot) {
              s += y[e.to] / (e.d + 2);
              w += 1 / (e.d + 2);
            }
          if (w) y[i] = lerp(y[i], s / w, 0.6);
        }
    };
    ease((i) => !motor[i] && !onBridge[i] && y[i] < 0, true, 10);

    /** Spread extreme heights along the graph at a maximum grade; `sign` -1 spreads dips. */
    const spread = (seeds: [number, number][], grade: number, foot: boolean, sign: 1 | -1) => {
      const heap = new Heap();
      for (const [h, k] of seeds) {
        if (h * sign > y[k] * sign) y[k] = h;
        heap.push(y[k] * sign, k);
      }
      while (heap.size) {
        const [p, k] = heap.pop();
        if (p < y[k] * sign - 1e-6) continue;
        for (const e of adj[k]) {
          if (e.foot !== foot || (foot && motor[e.to])) continue;
          const h = p - grade * e.d;
          if (h > y[e.to] * sign + 1e-3) {
            y[e.to] = h * sign;
            heap.push(h, e.to);
          }
        }
      }
    };
    spread(
      raise.filter(([, k]) => motor[k]),
      0.065,
      false,
      1,
    );
    ease((i) => motor[i] && !onBridge[i] && y[i] > 0.05, false, 3);
    spread(
      raise.filter(([, k]) => !motor[k]),
      0.09,
      true,
      1,
    );
    // Trails climb to meet the streets they join instead of jumping up at the last vertex.
    const joins: [number, number][] = [];
    for (let i = 0; i < n; i++) if (motor[i] && adj[i].some((e) => e.foot)) joins.push([y[i], i]);
    // Beside a raised street, a trail keeps the street's height instead of sagging between junctions.
    for (const r of this.roads) {
      if (!r.foot || r.c === 'crosswalk') continue;
      r.nodes.forEach((k, i) => {
        if (motor[k]) return;
        const a = r.nodes[Math.max(0, i - 1)];
        const b = r.nodes[Math.min(r.nodes.length - 1, i + 1)];
        const l = Math.hypot(x[b] - x[a], z[b] - z[a]) || 1;
        let h = 0.3;
        let gap = Infinity;
        for (const e of hash.at(x[k], z[k])) {
          const [c, d, ri] = edges[e];
          const o = this.roads[ri];
          if (!hasKerb(o.c)) continue;
          const dx = x[d] - x[c];
          const dz = z[d] - z[c];
          const m = Math.hypot(dx, dz) || 1;
          if (Math.abs((x[b] - x[a]) * dx + (z[b] - z[a]) * dz) / (l * m) < 0.92) continue;
          const t = clamp(((x[k] - x[c]) * dx + (z[k] - z[c]) * dz) / (m * m), 0, 1);
          const g = Math.hypot(x[k] - x[c] - dx * t, z[k] - z[c] - dz * t) - o.w / 2 - r.w / 2;
          if (g < 2.5 && g < gap) {
            gap = g;
            h = lerp(y[c], y[d], t);
          }
        }
        if (h > 0.3) joins.push([h, k]);
      });
    }
    spread(joins, 0.15, true, 1);
    spread(
      dips
        .filter((d) => !motor[d.node] && !onBridge[d.node])
        .map((d) => [clamp(Math.min(y[d.node], -3.7), WATER_Y + 0.9, 0), d.node]),
      0.11,
      true,
      -1,
    );
  }

  /** Cut trails and streets into the banks so ribbons sit flush with the ground. */
  private stamp() {
    const { hf, x, z, y } = this;
    const near = new Float32Array(hf.h.length).fill(Infinity);
    // Where a trail squeezes past a street the trail's cut wins, and the street gets a retaining wall.
    const claim = new Float32Array(hf.h.length).fill(Infinity);
    const level = new Float32Array(hf.h.length);
    for (const r of this.roads) {
      if (r.bridge || r.c === 'crosswalk') continue;
      const hw = r.w / 2;
      for (let i = 1; i < r.nodes.length; i++) {
        const [a, b] = [r.nodes[i - 1], r.nodes[i]];
        if (
          Math.min(
            y[a],
            y[b],
            hf.at(x[a], z[a]),
            hf.at(x[b], z[b]),
            hf.at((x[a] + x[b]) / 2, (z[a] + z[b]) / 2),
          ) > -0.05
        )
          continue;
        hf.near(x[a], z[a], x[b], z[b], hw + 14, (k, d, t) => {
          const e = Math.max(0, d - hw);
          const rank = r.c === 'cycleway' ? e - 5 : e;
          if (hf.wet[k] || rank >= claim[k]) return;
          claim[k] = rank;
          near[k] = e;
          level[k] = Math.min(0, lerp(y[a], y[b], t));
        });
      }
    }
    for (let k = 0; k < near.length; k++)
      if (near[k] < 14) hf.h[k] = lerp(level[k], hf.h[k], smooth(5.7, 14, near[k]));
  }

  addStrip(s: Strip) {
    const i = this.strips.length;
    this.strips.push(s);
    const m = s.hw;
    this.stripHash.insert(
      i,
      Math.min(s.ax, s.bx) - m,
      Math.min(s.az, s.bz) - m,
      Math.max(s.ax, s.bx) + m,
      Math.max(s.az, s.bz) + m,
    );
  }
  addWall(w: Wall) {
    const i = this.walls.length;
    this.walls.push(w);
    this.wallHash.insert(
      i,
      Math.min(w.ax, w.bx) - 1,
      Math.min(w.az, w.bz) - 1,
      Math.max(w.ax, w.bx) + 1,
      Math.max(w.az, w.bz) + 1,
    );
  }
  wallsAt(x: number, z: number) {
    return this.wallHash.at(x, z);
  }
  stripsAt(x: number, z: number) {
    return this.stripHash.at(x, z);
  }

  /** Distance past the edge of a strip (negative inside) and its height at the closest point. */
  static probe(s: Strip, x: number, z: number, out: { d: number; y: number; t: number }) {
    const dx = s.bx - s.ax;
    const dz = s.bz - s.az;
    const t = clamp(((x - s.ax) * dx + (z - s.az) * dz) / (dx * dx + dz * dz || 1e-9), 0, 1);
    out.d = Math.hypot(x - s.ax - dx * t, z - s.az - dz * t) - s.hw;
    out.y = s.ay + (s.by - s.ay) * t;
    out.t = t;
  }

  /** Is the point covered by a road or trail near height y? Used to trim kerbs, rails and planting. */
  covered(x: number, z: number, yy: number, pad: number, skip: number, foot = true): boolean {
    const p = { d: 0, y: 0, t: 0 };
    for (const i of this.stripHash.at(x, z)) {
      const s = this.strips[i];
      if (s.road === skip || s.road < 0) continue;
      const c = this.roads[s.road].c;
      if (!foot && (c === 'path' || c === 'pedestrian')) continue;
      Network.probe(s, x, z, p);
      if (p.d < pad && Math.abs(p.y - yy) < 1.2) return true;
    }
    return false;
  }

  /** Does a bike trail run through this point at any height? */
  trailAt(x: number, z: number, pad: number): boolean {
    const p = { d: 0, y: 0, t: 0 };
    return this.stripHash.at(x, z).some((i) => {
      const s = this.strips[i];
      if (s.road < 0 || this.roads[s.road].c !== 'cycleway') return false;
      Network.probe(s, x, z, p);
      return p.d < pad;
    });
  }

  /** Surface the wheel rests on given its current height; `out.road` on entry is the road it was on. */
  ground(x: number, z: number, y: number, out: Ground): Ground {
    const was = out.road;
    const floor = this.hf.at(x, z);
    out.y = floor;
    out.surface = 'grass';
    out.road = -1;
    const p = { d: 0, y: 0, t: 0 };
    let best = -1;
    let held = 0;
    for (const i of this.stripHash.at(x, z)) {
      const s = this.strips[i];
      Network.probe(s, x, z, p);
      if (p.d > 0 || p.y > y + 0.65 || p.y < floor - 0.12) continue;
      // Where ramps overlap, stay on the road already underfoot, or at least level with it, rather than hopping.
      const step = Math.abs(Math.max(p.y, floor) - y);
      const level = step < 0.35 && was >= 0 && s.road === was ? 2 : step < 0.2 ? 1 : 0;
      if (level < held) continue;
      // Bike lanes and streets win over the pavement they cut through.
      const rank = p.y * 10 + (s.surface === 'sidewalk' ? 0 : 1.6);
      if (best < 0 || rank > this.rank || level > held) {
        held = level;
        this.rank = rank;
        best = i;
        out.y = Math.max(p.y, floor);
        out.surface = s.surface;
        out.road = s.road;
      }
    }
    if (best < 0 && this.hf.isWet(x, z) && out.y < -0.8) out.surface = 'water';
    return out;
  }
  private rank = 0;

  /** Closest rideable point; `classes` narrows the search. */
  nearest(
    x: number,
    z: number,
    ok: (r: NetRoad) => boolean,
  ): { x: number; y: number; z: number; heading: number; road: NetRoad } | null {
    let best = Infinity;
    let res: ReturnType<Network['nearest']> = null;
    const p = { d: 0, y: 0, t: 0 };
    for (const s of this.strips) {
      if (s.road < 0 || Math.abs(s.ax - x) > 900 || Math.abs(s.az - z) > 900) continue;
      const r = this.roads[s.road];
      if (!ok(r)) continue;
      Network.probe(s, x, z, p);
      const d = p.d + s.hw;
      if (d < best) {
        best = d;
        res = {
          x: lerp(s.ax, s.bx, p.t),
          y: p.y,
          z: lerp(s.az, s.bz, p.t),
          heading: Math.atan2(s.bx - s.ax, -(s.bz - s.az)),
          road: r,
        };
      }
    }
    return res;
  }

  /** Nearest strip within about one hash cell: cheap enough to call for every lamp. */
  nearestLocal(x: number, z: number) {
    let best = Infinity;
    let res: { x: number; z: number; dx: number; dz: number; hw: number; trail: boolean } | null =
      null;
    const p = { d: 0, y: 0, t: 0 };
    for (const [ox, oz] of [
      [0, 0],
      [12, 0],
      [-12, 0],
      [0, 12],
      [0, -12],
    ])
      for (const i of this.stripHash.at(x + ox, z + oz)) {
        const s = this.strips[i];
        if (s.road < 0 || this.roads[s.road].c === 'crosswalk' || this.roads[s.road].c === 'rail')
          continue;
        Network.probe(s, x, z, p);
        if (p.d >= best) continue;
        best = p.d;
        const l = Math.hypot(s.bx - s.ax, s.bz - s.az) || 1;
        res = {
          x: lerp(s.ax, s.bx, p.t),
          z: lerp(s.az, s.bz, p.t),
          dx: (s.bx - s.ax) / l,
          dz: (s.bz - s.az) / l,
          hw: s.hw,
          trail: s.surface === 'trail',
        };
      }
    return res;
  }

  /** Vertices worth drawing: drops points that are collinear and level. */
  stations(r: NetRoad): number[] {
    const { x, z, y } = this;
    const n = r.nodes;
    const out = [n[0]];
    for (let i = 1; i < n.length - 1; i++) {
      const [a, b, c] = [out[out.length - 1], n[i], n[i + 1]];
      const l1 = Math.hypot(x[b] - x[a], z[b] - z[a]);
      const l2 = Math.hypot(x[c] - x[b], z[c] - z[b]);
      const cross =
        Math.abs((x[b] - x[a]) * (z[c] - z[b]) - (z[b] - z[a]) * (x[c] - x[b])) / (l1 * l2 || 1);
      const bend = Math.abs((y[b] - y[a]) / (l1 || 1) - (y[c] - y[b]) / (l2 || 1));
      if (cross > 0.012 || bend > 0.004 || (!r.foot && this.degree[b] > 2)) out.push(b);
    }
    out.push(n[n.length - 1]);
    return out;
  }
  points(ids: number[]): Pt[] {
    return ids.map((i) => [this.x[i], this.z[i]]);
  }
}
