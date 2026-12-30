/** Turns the network into tiled ribbon geometry: asphalt, trails, kerbs, bridge decks, rails and piers. */
import type { RoadClass } from './data';
import type { HeightField } from './heightfield';
import { KERB, type Network, type NetRoad, hasKerb } from './network';
import { GeoBuf, Tiles, clamp, lerp } from './util';

/** Surface codes read by the road shader (aux.x). */
export const S = {
  twoWay: 0,
  oneWay: 1,
  quiet: 2,
  plain: 3,
  trail: 4,
  path: 5,
  zebra: 6,
  freeway: 7,
  plaza: 8,
  rail: 9,
  kerb: 10,
  wall: 11,
  railing: 12,
} as const;

const CODE: Record<RoadClass, number> = {
  motorway: S.freeway,
  trunk: S.twoWay,
  primary: S.twoWay,
  secondary: S.twoWay,
  tertiary: S.twoWay,
  unclassified: S.quiet,
  residential: S.quiet,
  service: S.plain,
  link: S.oneWay,
  cycleway: S.trail,
  path: S.path,
  pedestrian: S.plaza,
  crosswalk: S.zebra,
  rail: S.rail,
};

type Station = { x: number; y: number; z: number; nx: number; nz: number; s: number; mark: number };

export function buildRoads(
  net: Network,
  hf: HeightField,
  tiles: Tiles<GeoBuf>,
  downtown: (x: number, z: number) => boolean,
) {
  net.roads.forEach((r, ri) => {
    const st = stationsOf(net, r);
    ribbon(r, st, tiles);
    if (r.c !== 'crosswalk' && r.c !== 'rail') structure(net, hf, r, ri, st, tiles);
    if (hasKerb(r.c) && !r.bridge) kerbs(net, hf, r, ri, st, tiles, downtown);
  });
  // Round off junctions so ribbons meeting at an angle leave no wedge-shaped gaps.
  for (let i = 0; i < net.x.length; i++) {
    const rad = net.reach[i];
    if (net.degree[i] < 2 || rad < 2.4) continue;
    const g = tiles.at(net.x[i], net.z[i]);
    const y = net.y[i] + 0.03;
    const aux = [S.plain, rad, 0, 0];
    const c = g.v(net.x[i], y, net.z[i], 0, 1, 0, 0, 0, aux);
    const N = 10;
    for (let k = 0; k < N; k++) {
      const a = (k / N) * Math.PI * 2;
      g.v(net.x[i] + Math.cos(a) * rad, y, net.z[i] + Math.sin(a) * rad, 0, 1, 0, 0, 0, aux);
    }
    for (let k = 0; k < N; k++) g.tri(c, c + 1 + ((k + 1) % N), c + 1 + k);
  }
}

function stationsOf(net: Network, r: NetRoad): Station[] {
  const ids = net.stations(r);
  const pts: { x: number; y: number; z: number; s: number; cross: number }[] = [];
  let s = 0;
  ids.forEach((id, i) => {
    if (i) s += Math.hypot(net.x[id] - net.x[ids[i - 1]], net.z[id] - net.z[ids[i - 1]]);
    const junction = !r.foot && net.degree[id] > 2;
    pts.push({
      x: net.x[id],
      y: net.y[id] + r.lift,
      z: net.z[id],
      s,
      cross: junction ? net.reach[id] + 5 : 0,
    });
  });
  // Lane markings stop short of junctions: add stations where the paint fades out.
  const cuts: number[] = [];
  const marked = r.c !== 'service' && r.c !== 'residential' && !r.foot;
  if (marked)
    for (const p of pts)
      if (p.cross)
        cuts.push(p.s - p.cross - 0.4, p.s - p.cross, p.s + p.cross, p.s + p.cross + 0.4);
  const markAt = (d: number) =>
    marked && pts.some((p) => p.cross && Math.abs(d - p.s) < p.cross + 0.2) ? 0 : 1;
  const all = [...pts];
  for (const c of cuts) {
    if (c <= 0.2 || c >= s - 0.2) continue;
    let i = 1;
    while (pts[i].s < c) i++;
    const t = (c - pts[i - 1].s) / (pts[i].s - pts[i - 1].s || 1);
    if (t < 0.001 || t > 0.999) continue;
    all.push({
      x: lerp(pts[i - 1].x, pts[i].x, t),
      y: lerp(pts[i - 1].y, pts[i].y, t),
      z: lerp(pts[i - 1].z, pts[i].z, t),
      s: c,
      cross: 0,
    });
  }
  all.sort((a, b) => a.s - b.s);
  return all.map((p, i) => {
    const a = all[Math.max(0, i - 1)];
    const b = all[Math.min(all.length - 1, i + 1)];
    const la = Math.hypot(p.x - a.x, p.z - a.z) || 1;
    const lb = Math.hypot(b.x - p.x, b.z - p.z) || 1;
    // Left normals of the two adjoining edges, mitred.
    let n1x = (p.z - a.z) / la,
      n1z = -(p.x - a.x) / la;
    let n2x = (b.z - p.z) / lb,
      n2z = -(b.x - p.x) / lb;
    if (i === 0) [n1x, n1z] = [n2x, n2z];
    if (i === all.length - 1) [n2x, n2z] = [n1x, n1z];
    let nx = n1x + n2x,
      nz = n1z + n2z;
    const l = Math.hypot(nx, nz) || 1;
    nx /= l;
    nz /= l;
    const m = 1 / clamp(nx * n1x + nz * n1z, 0.5, 1);
    return { x: p.x, y: p.y, z: p.z, nx: nx * m, nz: nz * m, s: p.s, mark: markAt(p.s) };
  });
}

function ribbon(r: NetRoad, st: Station[], tiles: Tiles<GeoBuf>) {
  const hw = r.w / 2;
  let code = CODE[r.c];
  if (code === S.twoWay && r.oneway) code = S.oneWay;
  const lanes = Math.max(1, Math.round(r.w / 3.4));
  for (let i = 1; i < st.length; i++) {
    const a = st[i - 1];
    const b = st[i];
    const g = tiles.at((a.x + b.x) / 2, (a.z + b.z) / 2);
    const vert = (p: Station, side: number) =>
      g.v(p.x + p.nx * hw * side, p.y, p.z + p.nz * hw * side, 0, 1, 0, side * hw, p.s, [
        code,
        hw,
        p.mark,
        lanes,
      ]);
    // side +1 is left of travel
    g.quad(vert(a, 1), vert(a, -1), vert(b, -1), vert(b, 1));
  }
}

/** Walk a strip edge and keep only the spans where `keep` holds, merged into long pieces. */
function spans(
  a: Station,
  b: Station,
  off: number,
  step: number,
  keep: (x: number, y: number, z: number) => boolean,
  emit: (t0: number, t1: number) => void,
) {
  const len = Math.hypot(b.x - a.x, b.z - a.z);
  const n = Math.max(1, Math.ceil(len / step));
  let from = -1;
  for (let k = 0; k <= n; k++) {
    const t = Math.min(1, (k + 0.5) / n);
    const ok =
      k < n &&
      keep(
        lerp(a.x + a.nx * off, b.x + b.nx * off, t),
        lerp(a.y, b.y, t),
        lerp(a.z + a.nz * off, b.z + b.nz * off, t),
      );
    if (ok && from < 0) from = k / n;
    if (!ok && from >= 0) {
      emit(from, k / n);
      from = -1;
    }
  }
}

const edge = (a: Station, b: Station, t: number, off: number, dy = 0): [number, number, number] => [
  lerp(a.x + a.nx * off, b.x + b.nx * off, t),
  lerp(a.y, b.y, t) + dy,
  lerp(a.z + a.nz * off, b.z + b.nz * off, t),
];

/** Side walls, parapets and piers wherever the surface stands above the ground. */
function structure(
  net: Network,
  hf: HeightField,
  r: NetRoad,
  ri: number,
  st: Station[],
  tiles: Tiles<GeoBuf>,
) {
  const hw = r.w / 2;
  let nextPier = 14;
  for (let i = 1; i < st.length; i++) {
    const a = st[i - 1];
    const b = st[i];
    const mx = (a.x + b.x) / 2;
    const mz = (a.z + b.z) / 2;
    let high = (a.y + b.y) / 2 - hf.at(mx, mz);
    for (const p of [a, b])
      for (const k of r.foot ? [0] : [-1, 0, 1])
        high = Math.max(high, p.y - hf.at(p.x + p.nx * hw * k, p.z + p.nz * hw * k));
    if (high < (r.bridge ? 0.12 : 0.3)) continue;
    // Tall approaches, and anything with a trail beneath, stand on piers; low ones are walled embankments.
    const deck = r.bridge || high > 2.6 || net.trailAt(mx, mz, hw);
    const g = tiles.at(mx, mz);
    const depth = deck ? (r.foot ? 0.5 : 1.1) : 0;
    const guard = high > 1.1;
    for (const side of [1, -1]) {
      const o = hw * side;
      spans(
        a,
        b,
        o + 0.3 * side,
        1,
        (x, y, z) => !net.covered(x, z, y, 0.55, ri),
        (t0, t1) => {
          const uv0 = lerp(a.s, b.s, t0);
          const uv1 = lerp(a.s, b.s, t1);
          const quad = (
            p0: [number, number, number],
            p1: [number, number, number],
            h0: number,
            h1: number,
            code: number,
            flip: boolean,
          ) => {
            const q: [number, number, number][] = [p0, p1, [p1[0], h1, p1[2]], [p0[0], h0, p0[2]]];
            const uvs: [number, number][] = [
              [uv0, p0[1]],
              [uv1, p1[1]],
              [uv1, h1],
              [uv0, h0],
            ];
            if (flip) {
              q.reverse();
              uvs.reverse();
            }
            g.face(q, uvs, [code, code === S.railing ? p0[1] : 0, 0, 0]);
          };
          const out = 0.22 * side;
          const top0 = edge(a, b, t0, o + out);
          const top1 = edge(a, b, t1, o + out);
          const low0 = deck ? top0[1] - depth : hf.at(top0[0], top0[2]) - 0.4;
          const low1 = deck ? top1[1] - depth : hf.at(top1[0], top1[2]) - 0.4;
          const outward = side < 0;
          quad(
            [top0[0], low0, top0[2]],
            [top1[0], low1, top1[2]],
            top0[1],
            top1[1],
            S.wall,
            !outward,
          );
          if (!guard) return;
          const ht = r.foot ? 1.25 : 0.95;
          if (r.foot) {
            quad(top0, top1, top0[1] + ht, top1[1] + ht, S.railing, !outward);
            quad(top0, top1, top0[1] + ht, top1[1] + ht, S.railing, outward);
          } else {
            quad(top0, top1, top0[1] + ht, top1[1] + ht, S.wall, !outward);
            const in0 = edge(a, b, t0, o - out * 0.3);
            const in1 = edge(a, b, t1, o - out * 0.3);
            quad(in0, in1, in0[1] + ht, in1[1] + ht, S.wall, outward);
            const cap: [number, number, number][] = [
              [in0[0], in0[1] + ht, in0[2]],
              [in1[0], in1[1] + ht, in1[2]],
              [top1[0], top1[1] + ht, top1[2]],
              [top0[0], top0[1] + ht, top0[2]],
            ];
            if (outward) cap.reverse();
            g.face(
              cap,
              [
                [0, 0],
                [1, 0],
                [1, 1],
                [0, 1],
              ],
              [S.wall, 0, 0, 0],
            );
          }
          net.addWall({
            ax: top0[0],
            az: top0[2],
            bx: top1[0],
            bz: top1[2],
            y0: Math.min(low0, low1),
            y1: Math.min(top0[1], top1[1]) + 0.9,
          });
        },
      );
    }
    if (!deck) continue;
    const under = [
      edge(a, b, 0, hw, -depth),
      edge(a, b, 1, hw, -depth),
      edge(a, b, 1, -hw, -depth),
      edge(a, b, 0, -hw, -depth),
    ];
    g.face(
      under,
      [
        [0, a.s],
        [0, b.s],
        [r.w, b.s],
        [r.w, a.s],
      ],
      [S.wall, 0, 0, 0],
    );
    for (; nextPier < b.s; nextPier += r.foot ? 18 : 26) {
      if (nextPier < a.s) continue;
      const t = (nextPier - a.s) / (b.s - a.s || 1);
      const [x, y, z] = edge(a, b, t, 0, -depth);
      const floor = hf.at(x, z);
      if (y - floor < 2.2) continue;
      const dx = (b.x - a.x) / (b.s - a.s || 1);
      const dz = (b.z - a.z) / (b.s - a.s || 1);
      for (const k of r.w > 9 ? [-0.6, 0.6] : [0]) {
        const px = x + dz * hw * k;
        const pz = z - dx * hw * k;
        if (blocked(net, px, pz, y)) continue;
        pier(g, px, pz, floor - 0.5, y, r.foot ? 0.35 : 0.65);
        for (const [cx, cz] of [
          [1, 0],
          [0, 1],
        ])
          net.addWall({
            ax: px - cx * 0.5,
            az: pz - cz * 0.5,
            bx: px + cx * 0.5,
            bz: pz + cz * 0.5,
            y0: floor - 1,
            y1: y,
          });
      }
    }
  }
}

/** True when a pier would land on a road or trail running below the deck. */
function blocked(net: Network, x: number, z: number, deck: number): boolean {
  const p = { d: 0, y: 0, t: 0 };
  for (const i of net.stripsAt(x, z)) {
    const s = net.strips[i];
    if (s.road < 0) continue;
    (net.constructor as typeof Network).probe(s, x, z, p);
    if (p.d < 1.1 && p.y < deck - 1) return true;
  }
  return false;
}

function pier(g: GeoBuf, x: number, z: number, y0: number, y1: number, r: number) {
  const N = 8;
  const base = g.count;
  for (let i = 0; i <= N; i++) {
    const a = (i / N) * Math.PI * 2;
    const c = Math.cos(a);
    const s = Math.sin(a);
    g.v(x + c * r, y0, z + s * r, c, 0, s, i, y0, [S.wall, 0, 0, 0]);
    g.v(x + c * r, y1, z + s * r, c, 0, s, i, y1, [S.wall, 0, 0, 0]);
  }
  for (let i = 0; i < N; i++)
    g.quad(base + i * 2, base + i * 2 + 1, base + i * 2 + 3, base + i * 2 + 2);
}

function kerbs(
  net: Network,
  hf: HeightField,
  r: NetRoad,
  ri: number,
  st: Station[],
  tiles: Tiles<GeoBuf>,
  downtown: (x: number, z: number) => boolean,
) {
  const hw = r.w / 2;
  for (let i = 1; i < st.length; i++) {
    const a = st[i - 1];
    const b = st[i];
    if (a.y > 0.4 || b.y > 0.4) continue;
    const mx = (a.x + b.x) / 2;
    const mz = (a.z + b.z) / 2;
    const w = downtown(mx, mz) ? 3.6 : 1.9;
    const g = tiles.at(mx, mz);
    for (const side of [1, -1])
      spans(
        a,
        b,
        (hw + w / 2) * side,
        3,
        (x, y, z) => hf.at(x, z) > -0.35 && !net.covered(x, z, y, w / 2 + 0.25, ri, false),
        (t0, t1) => {
          const y0 = KERB - r.lift;
          const p = (t: number, off: number, dy: number) => edge(a, b, t, (hw + off) * side, dy);
          const v0 = lerp(a.s, b.s, t0);
          const v1 = lerp(a.s, b.s, t1);
          const put = (q: [number, number, number][], uv: [number, number][]) => {
            if (side < 0) {
              q.reverse();
              uv.reverse();
            }
            g.face(q, uv, [S.kerb, w, 0, 0]);
          };
          put(
            [p(t0, 0, y0), p(t1, 0, y0), p(t1, w, y0), p(t0, w, y0)],
            [
              [0, v0],
              [0, v1],
              [w, v1],
              [w, v0],
            ],
          );
          put(
            [p(t0, 0, -0.05), p(t1, 0, -0.05), p(t1, 0, y0), p(t0, 0, y0)],
            [
              [0, v0],
              [0, v1],
              [0.1, v1],
              [0.1, v0],
            ],
          );
          put(
            [p(t0, w, y0), p(t1, w, y0), p(t1, w + 0.45, -0.08), p(t0, w + 0.45, -0.08)],
            [
              [w, v0],
              [w, v1],
              [w, v1],
              [w, v0],
            ],
          );
          const c0 = p(t0, w / 2, y0);
          const c1 = p(t1, w / 2, y0);
          net.addStrip({
            ax: c0[0],
            ay: c0[1],
            az: c0[2],
            bx: c1[0],
            by: c1[1],
            bz: c1[2],
            hw: w / 2,
            surface: 'sidewalk',
            road: -1,
          });
        },
      );
  }
}
