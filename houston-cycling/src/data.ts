/** Loads and decodes public/data/houston.json (written by scripts/fetch-houston.mjs). */
export type Pt = [number, number];
export type Bounds = { x0: number; z0: number; x1: number; z1: number };

/** Must match KIND in scripts/lib/encode.mjs. */
export const BKind = {
  house: 0,
  brick: 1,
  apartment: 2,
  office: 3,
  glass: 4,
  parking: 5,
  shed: 6,
  canopy: 7,
} as const;

export type RoadClass =
  | 'motorway'
  | 'trunk'
  | 'primary'
  | 'secondary'
  | 'tertiary'
  | 'unclassified'
  | 'residential'
  | 'service'
  | 'link'
  | 'cycleway'
  | 'path'
  | 'pedestrian'
  | 'crosswalk'
  | 'rail';

export type Building = { h: number; base: number; kind: number; name: string; ring: Pt[] };
/** `p` stays in integer decimetres so junction vertices can be matched exactly. */
export type Road = {
  c: RoadClass;
  w: number;
  p: Pt[];
  name: string;
  oneway: boolean;
  bridge: boolean;
  level: number;
};
export type Water = { kind: 'river' | 'lake' | 'pool'; name: string; rings: Pt[][] };
export type Area = {
  kind: 'grass' | 'wood' | 'sand' | 'parking' | 'pitch' | 'paved';
  park: boolean;
  name: string;
  rings: Pt[][];
};

export type City = {
  meta: {
    source: string;
    release: string | null;
    generated: string;
    attribution: string;
    note: string | null;
  };
  bounds: Bounds;
  buildings: Building[];
  far: Building[];
  roads: Road[];
  water: Water[];
  areas: Area[];
  trees: Pt[];
  lamps: Pt[];
  signals: Pt[];
  treeRows: Pt[][];
};

type Raw = {
  meta: City['meta'];
  bounds: Bounds;
  names: string[];
  buildings: number[][];
  far: number[][];
  roads: { c: RoadClass; w: number; p: number[]; n?: number; o?: 1; b?: 1; l?: number }[];
  water: { k: Water['kind']; n: number; r: number[][] }[];
  areas: { k: Area['kind']; r: number[][]; park?: 1; n?: number }[];
  trees: number[];
  lamps: number[];
  signals: number[];
  treeRows: number[][];
};

function unpack(a: number[], from = 0, scale = 0.1): Pt[] {
  const out: Pt[] = [];
  let x = 0;
  let z = 0;
  for (let i = from; i < a.length; i += 2) {
    x += a[i];
    z += a[i + 1];
    out.push([x * scale, z * scale]);
  }
  return out;
}

export async function loadCity(url: string): Promise<City> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Map data ${url}: HTTP ${res.status}`);
  const raw = (await res.json()) as Raw;
  const name = (i: number | undefined) => (i === undefined || i < 0 ? '' : raw.names[i]);
  const building = (b: number[]): Building => ({
    h: b[0] / 10,
    base: b[1] / 10,
    kind: b[2],
    name: name(b[3]),
    ring: unpack(b, 4),
  });
  return {
    meta: raw.meta,
    bounds: raw.bounds,
    buildings: raw.buildings.map(building),
    far: raw.far.map(building),
    roads: raw.roads.map((r) => ({
      c: r.c,
      w: r.w / 10,
      p: unpack(r.p, 0, 1),
      name: name(r.n),
      oneway: !!r.o,
      bridge: !!r.b,
      level: r.l ?? 0,
    })),
    water: raw.water.map((w) => ({ kind: w.k, name: name(w.n), rings: w.r.map((r) => unpack(r)) })),
    areas: raw.areas.map((a) => ({
      kind: a.k,
      park: !!a.park,
      name: name(a.n),
      rings: a.r.map((r) => unpack(r)),
    })),
    trees: unpack(raw.trees),
    lamps: unpack(raw.lamps),
    signals: unpack(raw.signals),
    treeRows: raw.treeRows.map((r) => unpack(r)),
  };
}
