// Common feature model -> compact houston.json.
// All coordinates become integers in decimetres; every vertex after the first is a delta.
import {
  ORIGIN,
  area,
  centroid,
  clipLine,
  clipRing,
  openRing,
  project,
  projectBox,
  simplify,
  simplifyRing,
} from './geo.mjs';

const dm = (v) => Math.round(v * 10);
function pack(pts) {
  const out = [];
  let px = 0;
  let py = 0;
  for (const [x, y] of pts) {
    const ix = dm(x);
    const iy = dm(y);
    out.push(ix - px, iy - py);
    px = ix;
    py = iy;
  }
  return out;
}

// Must match `BKind` in src/data.ts.
const KIND = {
  house: 0,
  brick: 1,
  apartment: 2,
  office: 3,
  glass: 4,
  parking: 5,
  shed: 6,
  canopy: 7,
};

function buildingKind(cls, h, a) {
  if (/^(roof|carport|canopy)$/.test(cls)) return KIND.canopy;
  if (/^parking$|^garages$/.test(cls) && a > 500) return KIND.parking;
  if (h > 95) return KIND.glass;
  if (/^(house|detached|semidetached_house|terrace|bungalow|garage)$/.test(cls)) return KIND.house;
  if (/^(industrial|warehouse|shed|service|hangar)$/.test(cls)) return KIND.shed;
  if (/^(apartments|dormitory|hotel|residential)$/.test(cls))
    return a < 320 && h < 13 ? KIND.house : KIND.apartment;
  if (h > 32) return KIND.office;
  if (a < 330 && h < 12) return KIND.house;
  if (a > 5000 && h < 13) return KIND.shed;
  return h > 14 ? KIND.apartment : KIND.brick;
}

function defaultHeight(cls, a) {
  if (/^(garage|shed|carport|roof)$/.test(cls)) return 3.2;
  if (cls === 'parking') return 12;
  if (/^(apartments|office|hotel)$/.test(cls)) return 12;
  return a < 90 ? 3.4 : a < 330 ? 5.8 : 6.5;
}

const WIDTH = {
  motorway: 13,
  trunk: 12,
  primary: 12,
  secondary: 11,
  tertiary: 10,
  unclassified: 7.5,
  residential: 8,
  living_street: 6,
  service: 4.5,
  link: 6.5,
  cycleway: 3.2,
  path: 2,
  pedestrian: 5,
  crosswalk: 3,
  rail: 3,
};

function roadClass(r) {
  if (r.tunnel) return null;
  if (r.cls === 'rail') return r.sub === 'subway' ? null : 'rail';
  if (/^(footway|path|bridleway|track)$/.test(r.cls)) {
    if (r.sub === 'crosswalk' || r.sub === 'crossing') return 'crosswalk';
    // Kerbside pavements are generated from the street itself, so mapped ones would double up.
    if (r.sub === 'sidewalk' || r.level < 0) return null;
    return 'path';
  }
  if (r.cls === 'cycleway' || r.cls === 'pedestrian') return r.cls;
  if (r.cls === 'service' && r.sub === 'parking_aisle') return null;
  if (r.sub === 'link') return 'link';
  if (r.cls === 'living_street') return 'residential';
  return r.cls in WIDTH ? r.cls : null;
}

const AREA_CAT = [
  [
    /^(park|garden|grass|recreation_ground|cemetery|grave_yard|meadow|golf_course|fairway|green|tee|dog_park|grassland|flowerbed|zoo)$/,
    'grass',
  ],
  [/^(wood|forest|scrub|shrubbery)$/, 'wood'],
  [/^(sand|bunker|beach)$/, 'sand'],
  [/^(parking)$/, 'parking'],
  [/^(pitch|playground|track)$/, 'pitch'],
  [/^(commercial|retail|industrial|pedestrian|plaza|construction|brownfield)$/, 'paved'],
];
// Large mapped parks also drive tree scattering and the minimap.
const PARKISH = /^(park|golf_course|cemetery|garden|dog_park)$/;

export function encode(f, box, { source, release = null, note = null }) {
  const r = projectBox(box);
  const inBox = ([x, z]) => x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1;
  const names = [];
  const nameIx = new Map();
  const nid = (n) => {
    if (!n) return -1;
    if (!nameIx.has(n)) {
      nameIx.set(n, names.length);
      names.push(n);
    }
    return nameIx.get(n);
  };

  const buildings = [];
  const far = [];
  for (const b of f.buildings) {
    if (b.outline || !b.rings[0] || b.rings[0].length < 4) continue;
    let ring = openRing(b.rings[0].map(project));
    const a = Math.abs(area(ring));
    if (a < 14) continue;
    const near = inBox(centroid(ring));
    const h = b.height > 0 ? b.height : b.levels > 0 ? b.levels * 3.4 + 1 : defaultHeight(b.cls, a);
    if (!near && h < 45) continue;
    ring = simplifyRing(ring, near ? 0.35 : 1.5);
    if (ring.length < 3) continue;
    if (area(ring) < 0) ring.reverse();
    const base = Math.min(b.minHeight ?? 0, h - 1);
    (near ? buildings : far).push([
      dm(h),
      dm(Math.max(0, base)),
      buildingKind(b.cls, h, a),
      nid(h > 60 || b.name?.length < 40 ? b.name : null),
      ...pack(ring),
    ]);
  }

  const roads = [];
  for (const s of f.roads) {
    const c = roadClass(s);
    if (!c || s.line.length < 2) continue;
    const mapped = s.width >= 1.5 && s.width < 30 && !/^(rail|crosswalk)$/.test(c) ? s.width : 0;
    const w =
      mapped ||
      (s.sub === 'driveway'
        ? 3.2
        : s.oneway && /^(primary|secondary|tertiary)$/.test(c)
          ? WIDTH[c] - 1.5
          : WIDTH[c]);
    for (const piece of clipLine(s.line.map(project), r)) {
      // Tolerance 0 keeps every shared junction vertex; collinear ones are dropped at mesh time.
      const e = { c, w: dm(w), p: pack(simplify(piece, 0)) };
      const n = nid(s.name);
      if (n >= 0) e.n = n;
      if (s.oneway) e.o = 1;
      if (s.bridge) e.b = 1;
      if (s.level) e.l = s.level;
      roads.push(e);
    }
  }

  const margin = { x0: r.x0 - 60, x1: r.x1 + 60, z0: r.z0 - 60, z1: r.z1 + 60 };
  const water = [];
  const flows = [];
  for (const w of f.water) {
    if (w.rings) {
      const rings = w.rings
        .map((g) => simplifyRing(clipRing(openRing(g.map(project)), margin), 0.6))
        .filter((g) => g.length > 2);
      if (!rings.length || Math.abs(area(rings[0])) < 12) continue;
      const kind =
        w.cls === 'river' || w.cls === 'canal'
          ? 'river'
          : /^(pool|fountain|basin)$/.test(w.cls) || w.name === 'The Cistern'
            ? 'pool'
            : 'lake';
      if (w.name === 'The Cistern') continue; // an underground reservoir; open lawn above
      water.push({ k: kind, n: nid(w.name), r: rings.map(pack) });
    } else if (w.cls === 'river' || w.cls === 'canal') {
      for (const p of clipLine(w.line.map(project), margin))
        flows.push({ n: nid(w.name), p: pack(simplify(p, 0.8)) });
    }
  }

  const areas = [];
  for (const a of f.areas) {
    const cat = AREA_CAT.find(([re]) => re.test(a.cls))?.[1];
    if (!cat) continue;
    const rings = a.rings
      .map((g) => simplifyRing(clipRing(openRing(g.map(project)), margin), 0.8))
      .filter((g) => g.length > 2);
    if (!rings.length || Math.abs(area(rings[0])) < 10) continue;
    const e = { k: cat, r: rings.map(pack) };
    if (PARKISH.test(a.cls)) e.park = 1;
    if (a.name) e.n = nid(a.name);
    areas.push(e);
  }

  const pts = (kind) =>
    pack(
      f.points
        .filter((p) => p.kind === kind)
        .map((p) => project(p.at))
        .filter(inBox),
    );
  return {
    meta: {
      source,
      release,
      note,
      generated: new Date().toISOString().slice(0, 10),
      attribution:
        '© OpenStreetMap contributors (ODbL)' +
        (/overture/i.test(source) ? ', Overture Maps Foundation' : ''),
      origin: ORIGIN,
      box,
      units: 'decimetres, delta-encoded [x, z, dx, dz, ...]; +x east, +z south',
    },
    bounds: r,
    names,
    buildings,
    far,
    roads,
    water,
    flows,
    areas,
    trees: pts('tree'),
    lamps: pts('lamp'),
    signals: pts('signal'),
    treeRows: f.treeRows.flatMap((l) => clipLine(l.map(project), r)).map(pack),
  };
}
