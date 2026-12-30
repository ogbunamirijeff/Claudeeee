// Offline stand-in for the map sources: real control points, procedural blocks between them.
import { BOX, ORIGIN, project, projectBox, unproject } from './geo.mjs';
import { LINES, RIVERS, TOWERS } from './fallback-seed.mjs';

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const P = ([lat, lon]) => project([lon, lat]);
const inside = (x, z, ring) => {
  let v = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++)
    if (
      ring[i][1] > z !== ring[j][1] > z &&
      x < ((ring[j][0] - ring[i][0]) * (z - ring[i][1])) / (ring[j][1] - ring[i][1]) + ring[i][0]
    )
      v = !v;
  return v;
};
function segDist(x, z, a, b) {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const t = Math.max(
    0,
    Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1)),
  );
  return Math.hypot(x - a[0] - dx * t, z - a[1] - dz * t);
}
const lineDist = (x, z, l) => {
  let d = Infinity;
  for (let i = 1; i < l.length; i++) d = Math.min(d, segDist(x, z, l[i - 1], l[i]));
  return d;
};
/** Widen a centreline into a channel polygon. */
function channel(line, w) {
  const left = [];
  const right = [];
  line.forEach((p, i) => {
    const a = line[Math.max(0, i - 1)];
    const b = line[Math.min(line.length - 1, i + 1)];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const n = [((b[1] - a[1]) / l) * w, (-(b[0] - a[0]) / l) * w];
    left.push([p[0] + n[0], p[1] + n[1]]);
    right.push([p[0] - n[0], p[1] - n[1]]);
  });
  const ring = [...left, ...right.reverse()];
  return [...ring, ring[0]];
}
const cross = (a, b, c, d) => {
  const o = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(a, b, c),
    d2 = o(a, b, d),
    d3 = o(c, d, a),
    d4 = o(c, d, b);
  return d1 * d2 < 0 && d3 * d4 < 0 ? d3 / (d3 - d4) : null;
};

// Street grids. Downtown and Midtown share the 1836 survey angle; Montrose and the Heights run due north.
const GRIDS = [
  {
    name: 'Downtown',
    ring: [
      [29.7625, -95.369],
      [29.7655, -95.3565],
      [29.7568, -95.3545],
      [29.7475, -95.3605],
      [29.7462, -95.3685],
      [29.7535, -95.3745],
      [29.7595, -95.3715],
    ],
    angle: 0.595,
    du: 100,
    dv: 100,
    cls: 'secondary',
    oneway: true,
    lot: 'blocks',
  },
  {
    name: 'Midtown',
    ring: [
      [29.7535, -95.3755],
      [29.7462, -95.3685],
      [29.7345, -95.3765],
      [29.7335, -95.3835],
      [29.7375, -95.3895],
      [29.7465, -95.3865],
    ],
    angle: 0.595,
    du: 100,
    dv: 100,
    cls: 'residential',
    lot: 'mixed',
  },
  {
    name: 'Montrose',
    ring: [
      [29.7565, -95.4145],
      [29.7565, -95.392],
      [29.7465, -95.388],
      [29.7335, -95.391],
      [29.7335, -95.4145],
    ],
    angle: 0,
    du: 165,
    dv: 95,
    cls: 'residential',
    lot: 'houses',
  },
  {
    name: 'Museum District',
    ring: [
      [29.733, -95.4145],
      [29.733, -95.377],
      [29.7255, -95.38],
      [29.7255, -95.4145],
    ],
    angle: 0,
    du: 150,
    dv: 95,
    cls: 'residential',
    lot: 'houses',
  },
  {
    name: 'Washington Avenue',
    ring: [
      [29.776, -95.4145],
      [29.776, -95.372],
      [29.7685, -95.372],
      [29.7665, -95.4145],
    ],
    angle: 0,
    du: 150,
    dv: 95,
    cls: 'residential',
    lot: 'houses',
  },
  {
    name: 'Fourth Ward',
    ring: [
      [29.7588, -95.3915],
      [29.7588, -95.3775],
      [29.7545, -95.376],
      [29.7475, -95.3868],
      [29.7565, -95.3915],
    ],
    angle: 0,
    du: 110,
    dv: 90,
    cls: 'residential',
    lot: 'mixed',
  },
  {
    name: 'Sixth Ward',
    ring: [
      [29.7683, -95.3855],
      [29.7683, -95.3712],
      [29.7645, -95.3712],
      [29.7645, -95.3855],
    ],
    angle: 0,
    du: 110,
    dv: 90,
    cls: 'residential',
    lot: 'houses',
  },
  {
    name: 'Third Ward',
    ring: [
      [29.7455, -95.3675],
      [29.7475, -95.3595],
      [29.7475, -95.3545],
      [29.716, -95.3545],
      [29.716, -95.377],
      [29.7335, -95.376],
    ],
    angle: 0.595,
    du: 130,
    dv: 95,
    cls: 'residential',
    lot: 'houses',
  },
];

export function generateFallback() {
  const r = rng(1836);
  const box = projectBox(BOX);
  const inBox = (x, z) => x > box.x0 && x < box.x1 && z > box.z0 && z < box.z1;
  const f = { buildings: [], roads: [], water: [], areas: [], points: [], treeRows: [] };
  const geo = (pts) => pts.map(unproject);

  const rivers = Object.entries(RIVERS).flatMap(([name, ls]) =>
    ls.map((l) => ({ name, l: l.map(P), w: /Buffalo/.test(name) ? 11 : 8 })),
  );
  for (const v of rivers)
    f.water.push(
      { cls: 'river', name: v.name, rings: [geo(channel(v.l, v.w))] },
      { cls: 'river', name: v.name, line: geo(v.l) },
    );
  const riverDist = (x, z) => Math.min(...rivers.map((v) => lineDist(x, z, v.l) - v.w));

  const oval = (lat, lon, rx, rz) => {
    const [cx, cz] = P([lat, lon]);
    return Array.from({ length: 33 }, (_, i) => [
      cx + Math.cos((i / 32) * 2 * Math.PI) * rx * (1 + 0.12 * Math.sin(i)),
      cz + Math.sin((i / 32) * 2 * Math.PI) * rz,
    ]);
  };
  const lakes = [oval(29.7177, -95.3916, 150, 78)];
  f.water.push({ cls: 'lake', name: 'McGovern Lake', rings: [geo(lakes[0])] });
  const [rx, rz] = P([29.72, -95.3909]);
  f.water.push({
    cls: 'pool',
    name: 'Mary Gibbs and Jesse H. Jones Reflecting Pool',
    rings: [
      geo([
        [rx - 12, rz - 110],
        [rx + 12, rz - 110],
        [rx + 12, rz + 110],
        [rx - 12, rz + 110],
        [rx - 12, rz - 110],
      ]),
    ],
  });

  const park = (name, cls, pts) =>
    f.areas.push({ cls, name, rings: [[...pts, pts[0]].map(([a, b]) => [b, a])] });
  park('Buffalo Bayou Park', 'park', [
    [29.7643, -95.4085],
    [29.7643, -95.394],
    [29.7628, -95.386],
    [29.7632, -95.376],
    [29.762, -95.3705],
    [29.7603, -95.3755],
    [29.7597, -95.38],
    [29.7592, -95.394],
    [29.7592, -95.4085],
  ]);
  park('Eleanor Tinsley Park', 'park', [
    [29.7622, -95.3806],
    [29.762, -95.3758],
    [29.7604, -95.3754],
    [29.7603, -95.3806],
  ]);
  park('Hermann Park', 'park', [
    [29.7236, -95.3903],
    [29.7213, -95.3835],
    [29.7168, -95.3812],
    [29.713, -95.384],
    [29.713, -95.3965],
    [29.7215, -95.392],
  ]);
  park('Menil Park', 'park', [
    [29.7378, -95.3974],
    [29.7378, -95.3963],
    [29.7371, -95.3963],
    [29.7371, -95.3974],
  ]);
  const parks = f.areas.map((a) => a.rings[0].map(project));

  // Real arterials and trails, bridged wherever they cross water.
  const lines = [];
  const addRoad = (cls, name, pts, oneway = false) => {
    const cuts = [];
    let s = 0;
    for (let i = 1; i < pts.length; i++) {
      const len = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      for (const v of rivers)
        for (let k = 1; k < v.l.length; k++) {
          const t = cross(v.l[k - 1], v.l[k], pts[i - 1], pts[i]);
          if (t !== null) cuts.push([s + t * len - 34, s + t * len + 34]);
        }
      s += len;
    }
    const at = (d) => {
      let q = 0;
      for (let i = 1; i < pts.length; i++) {
        const len = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
        if (q + len >= d || i === pts.length - 1) {
          const t = Math.max(0, Math.min(1, (d - q) / (len || 1)));
          return [
            pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t,
            pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t,
          ];
        }
        q += len;
      }
      return pts.at(-1);
    };
    const slice = (a, b) => {
      const out = [at(a)];
      let q = 0;
      for (let i = 1; i < pts.length - 1; i++) {
        q += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
        if (q > a + 0.5 && q < b - 0.5) out.push(pts[i]);
      }
      out.push(at(b));
      return out;
    };
    const elevated = cls === 'motorway';
    const put = (a, b, bridge) =>
      b - a > 1 &&
      f.roads.push({
        cls,
        sub: '',
        name,
        oneway,
        line: geo(slice(a, b)),
        bridge,
        tunnel: false,
        level: bridge ? 1 : 0,
      });
    let from = 0;
    if (elevated) put(0, s, true);
    else {
      for (const [a, b] of cuts.sort((p, q) => p[0] - q[0])) {
        if (a < from) continue;
        put(from, a, false);
        put(Math.max(0, a), Math.min(s, b), true);
        from = b;
      }
      put(from, s, false);
    }
    lines.push({ cls, pts });
  };
  for (const [name, cls, pts] of LINES) addRoad(cls, name, pts.map(P), cls === 'motorway');
  // Pedestrian bridges of Buffalo Bayou Park.
  for (const [name, lat, lon] of [
    ['Rosemont Bridge', 29.7618, -95.3915],
    ['Jackson Hill Bridge', 29.7625, -95.4017],
    ['Carruth Bridge', 29.7628, -95.3727],
  ]) {
    const [x, z] = P([lat, lon]);
    addRoad('cycleway', name, [
      [x - 8, z - 75],
      [x, z],
      [x + 8, z + 75],
    ]);
  }

  const clear = (x, z, pad) => {
    if (riverDist(x, z) < 22 + pad || lakes.some((l) => inside(x, z, l))) return false;
    if (parks.some((p) => inside(x, z, p))) return false;
    return lines.every((l) =>
      Math.abs(l.pts[0][0] - x) > 9000
        ? true
        : lineDist(x, z, l.pts) > pad + (l.cls === 'motorway' ? 10 : 7),
    );
  };
  const box4 = (cx, cz, w, d, a, h, cls, name) => {
    const c = Math.cos(a);
    const s = Math.sin(a);
    const ring = [
      [-w, -d],
      [w, -d],
      [w, d],
      [-w, d],
      [-w, -d],
    ].map(([u, v]) => [cx + (u * c - v * s) / 2, cz + (u * s + v * c) / 2]);
    f.buildings.push({ rings: [geo(ring)], height: h, cls, name, part: false, outline: false });
  };

  const towers = TOWERS.map(([lat, lon, h, side, name]) => ({ c: P([lat, lon]), h, side, name }));
  for (const t of towers)
    box4(
      t.c[0],
      t.c[1],
      t.side,
      t.side,
      inside(t.c[0], t.c[1], GRIDS[0].ring.map(P)) ? 0.595 : 0,
      t.h,
      'office',
      t.name || undefined,
    );

  const O = project([ORIGIN.lon, ORIGIN.lat]);
  for (const g of GRIDS) {
    const ring = g.ring.map(P);
    const c = Math.cos(g.angle);
    const s = Math.sin(g.angle);
    const W = (u, v) => [O[0] + u * c - v * s, O[1] + u * s + v * c];
    const ok = (x, z) =>
      inBox(x, z) &&
      inside(x, z, ring) &&
      riverDist(x, z) > 26 &&
      !parks.some((p) => inside(x, z, p));
    const run = (fixed, step, along) => {
      for (let i = -60; i <= 60; i++) {
        let cur = [];
        const flush = () => {
          if (cur.length > 1)
            f.roads.push({
              cls: g.cls,
              sub: '',
              name: undefined,
              oneway: !!g.oneway,
              line: geo(cur),
              bridge: false,
              tunnel: false,
              level: 0,
            });
          cur = [];
        };
        for (let j = -60; j <= 60; j++) {
          const p = fixed === 'u' ? W(i * step, j * along) : W(j * along, i * step);
          if (ok(...p)) cur.push(p);
          else flush();
        }
        flush();
      }
    };
    run('u', g.du, g.dv);
    run('v', g.dv, g.du);
    for (let i = -60; i < 60; i++)
      for (let j = -60; j < 60; j++) {
        const [mx, mz] = W((i + 0.5) * g.du, (j + 0.5) * g.dv);
        if (!ok(mx, mz)) continue;
        if (g.lot === 'houses') {
          for (let u = 14; u < g.du - 12; u += 15.5)
            for (const v of [19, g.dv - 19]) {
              const [x, z] = W(i * g.du + u + r() * 2, j * g.dv + v);
              if (r() < 0.93 && clear(x, z, 9))
                box4(x, z, 9 + r() * 3, 13 + r() * 5, g.angle, 4.6 + r() * 5, 'house');
            }
        } else {
          for (const [du, dv] of [
            [-0.21, -0.21],
            [0.21, -0.21],
            [-0.21, 0.21],
            [0.21, 0.21],
          ]) {
            const [x, z] = W((i + 0.5 + du) * g.du, (j + 0.5 + dv) * g.dv);
            if (
              r() < (g.lot === 'blocks' ? 0.18 : 0.35) ||
              !clear(x, z, 19) ||
              towers.some((t) => Math.hypot(t.c[0] - x, t.c[1] - z) < t.side * 0.72 + 24)
            )
              continue;
            const tall = g.lot === 'blocks' ? 10 + r() ** 2 * 75 : 6 + r() ** 2 * 20;
            box4(
              x,
              z,
              g.du * 0.36,
              g.dv * 0.36,
              g.angle,
              tall,
              r() < 0.12 ? 'parking' : tall > 25 ? 'office' : 'commercial',
            );
          }
        }
      }
  }
  // Hermann Park loop and the paths around the lake.
  const lake = lakes[0].map(([x, z]) => {
    const [cx, cz] = P([29.7177, -95.3916]);
    return [cx + (x - cx) * 1.17, cz + (z - cz) * 1.3];
  });
  f.roads.push({
    cls: 'cycleway',
    sub: '',
    name: 'Hermann Park Loop',
    oneway: false,
    line: geo(lake),
    bridge: false,
    tunnel: false,
    level: 0,
  });
  return f;
}
