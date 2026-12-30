// OpenStreetMap Overpass API source -> common feature model (see encode.mjs).
export const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

const bbox = (b) => `${b.south},${b.west},${b.north},${b.east}`;

export const queries = (box, far) => ({
  buildings: `(way["building"](${bbox(box)});relation["building"]["type"="multipolygon"](${bbox(box)});way["building:part"](${bbox(box)});way["building"]["height"~"^([4-9][0-9]|[1-3][0-9][0-9])"](${bbox(far)}););`,
  ways: `(way["highway"](${bbox(box)});way["railway"~"^(rail|light_rail|tram)$"](${bbox(box)}););`,
  nature: `(way["waterway"~"^(river|canal|stream|riverbank)$"](${bbox(box)});way["natural"~"^(water|wood|sand|tree_row)$"](${bbox(box)});relation["natural"="water"](${bbox(box)});way["leisure"~"^(park|garden|pitch|golf_course|dog_park|playground|swimming_pool)$"](${bbox(box)});relation["leisure"~"^(park|golf_course)$"](${bbox(box)});way["landuse"~"^(grass|cemetery|recreation_ground|meadow|forest)$"](${bbox(box)});way["amenity"="parking"](${bbox(box)}););`,
  points: `(node["natural"="tree"](${bbox(box)});node["highway"~"^(street_lamp|traffic_signals)$"](${bbox(box)}););`,
});

export async function fetchOverpass(box, far, { timeoutMs = 90_000, log = () => {} } = {}) {
  const elements = [];
  let host = 0;
  for (const [name, body] of Object.entries(queries(box, far))) {
    const ql = `[out:json][timeout:${Math.round(timeoutMs / 1000)}];${body}out tags geom;`;
    let done = false;
    const errors = [];
    // Stick with the mirror that last worked; try each at most once per query.
    for (let k = 0; k < ENDPOINTS.length && !done; k++) {
      const url = ENDPOINTS[(host + k) % ENDPOINTS.length];
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': 'houston-cycling-data-fetch/1.0',
          },
          body: 'data=' + encodeURIComponent(ql),
          signal: AbortSignal.timeout(timeoutMs + 10_000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        // Overpass reports a server-side timeout as HTTP 200 with a remark and partial data.
        if (/error|timed out/i.test(json.remark ?? '')) throw new Error(json.remark);
        elements.push(...json.elements);
        log(`  overpass ${name}: ${json.elements.length} elements`);
        host = (host + k) % ENDPOINTS.length;
        done = true;
      } catch (err) {
        errors.push(`${new URL(url).host}: ${err.cause?.message ?? err.message}`);
      }
    }
    if (!done) throw new Error(errors.join('; '));
  }
  return fromOverpass(elements);
}

const num = (v) => {
  const m = /^\s*(\d+(?:\.\d+)?)\s*('|ft|feet)?/.exec(v ?? '');
  return m ? Number(m[1]) * (m[2] ? 0.3048 : 1) : undefined;
};
const line = (g) => g.filter(Boolean).map((p) => [p.lon, p.lat]);

/** Join multipolygon member ways end-to-end into closed rings. */
export function stitch(ways) {
  const same = (a, b) => a[0] === b[0] && a[1] === b[1];
  const left = ways.map((w) => w.slice());
  const rings = [];
  while (left.length) {
    let cur = left.pop();
    for (let grown = true; grown && !same(cur[0], cur.at(-1));) {
      grown = false;
      for (let i = 0; i < left.length; i++) {
        const w = left[i];
        if (same(cur.at(-1), w[0])) cur = cur.concat(w.slice(1));
        else if (same(cur.at(-1), w.at(-1))) cur = cur.concat(w.slice(0, -1).reverse());
        else continue;
        left.splice(i, 1);
        grown = true;
        break;
      }
    }
    if (cur.length > 3) rings.push(cur);
  }
  return rings;
}

export function fromOverpass(elements) {
  const f = { buildings: [], roads: [], water: [], areas: [], points: [], treeRows: [] };
  const seen = new Set();
  for (const e of elements) {
    const key = `${e.type}/${e.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const t = e.tags ?? {};
    if (e.type === 'node') {
      const kind = t.natural === 'tree' ? 'tree' : t.highway === 'street_lamp' ? 'lamp' : 'signal';
      f.points.push({ kind, at: [e.lon, e.lat] });
      continue;
    }
    const geom = e.geometry ? line(e.geometry) : [];
    const polys =
      e.type === 'relation'
        ? stitch(
            e.members
              .filter((m) => m.type === 'way' && m.role !== 'inner' && m.geometry)
              .map((m) => line(m.geometry)),
          ).map((o) => [o])
        : [[geom]];
    // Inner rings are attached to the first outer; the corridor has no multi-outer relation with holes.
    if (e.type === 'relation' && polys.length)
      polys[0].push(
        ...stitch(
          e.members.filter((m) => m.role === 'inner' && m.geometry).map((m) => line(m.geometry)),
        ),
      );

    if (t.building || t['building:part']) {
      if (t.location === 'underground') continue;
      for (const rings of polys)
        f.buildings.push({
          rings,
          height: num(t.height ?? t['building:height']),
          levels: num(t['building:levels']),
          minHeight: num(t.min_height),
          cls: t.building ?? t['building:part'],
          name: t.name,
          part: !t.building,
          outline: false,
        });
    } else if (t.highway || t.railway) {
      if (t.area === 'yes' || /^(construction|proposed|raceway|corridor)$/.test(t.highway ?? ''))
        continue;
      const link = /_link$/.test(t.highway ?? '');
      f.roads.push({
        cls: t.railway ? 'rail' : t.highway.replace('_link', ''),
        sub: link ? 'link' : (t.footway ?? t.service ?? ''),
        name: t.name,
        oneway: t.oneway === 'yes' || t.junction === 'roundabout' || t.highway === 'motorway',
        line: geom,
        bridge: !!t.bridge && t.bridge !== 'no',
        tunnel: !!t.tunnel && t.tunnel !== 'no',
        level: Number(t.layer) || 0,
        width: num(t.width),
      });
    } else if (t.waterway && t.waterway !== 'riverbank') {
      f.water.push({ cls: t.waterway, name: t.name, line: geom });
    } else if (t.natural === 'tree_row') {
      f.treeRows.push(geom);
    } else if (
      t.natural === 'water' ||
      t.waterway === 'riverbank' ||
      t.leisure === 'swimming_pool'
    ) {
      const cls =
        t.leisure === 'swimming_pool'
          ? 'pool'
          : t.water === 'river' || t.waterway
            ? 'river'
            : (t.water ?? 'water');
      for (const rings of polys) f.water.push({ cls, name: t.name, rings });
    } else {
      const cls = t.leisure ?? t.landuse ?? t.natural ?? t.amenity;
      for (const rings of polys) f.areas.push({ cls, name: t.name, rings });
    }
  }
  return f;
}
