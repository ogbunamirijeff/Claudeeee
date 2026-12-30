// Overture Maps (monthly open release built from OpenStreetMap) -> common feature model.
import { latestRelease, readOverture } from './overture.mjs';

const nameOf = (r) => r.names?.primary ?? undefined;
const polysOf = (g) =>
  g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
const linesOf = (g) =>
  g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];

/** Cut a line at the fractions where bridge / tunnel / level attributes change. */
export function splitByRules(line, flags, levels) {
  const rules = [];
  for (const f of flags ?? [])
    for (const v of f.values ?? [])
      if (/is_(bridge|tunnel)/.test(v)) rules.push([f.between ?? [0, 1], v.slice(3), true]);
  for (const l of levels ?? []) rules.push([l.between ?? [0, 1], 'level', l.value]);
  const cuts = [...new Set([0, 1, ...rules.flatMap((r) => r[0])])].sort((a, b) => a - b);
  // Fractions are measured along the ground, so correct longitude for latitude.
  const k = Math.cos((line[0][1] * Math.PI) / 180);
  const acc = [0];
  for (let i = 1; i < line.length; i++)
    acc.push(
      acc[i - 1] + Math.hypot((line[i][0] - line[i - 1][0]) * k, line[i][1] - line[i - 1][1]),
    );
  const total = acc.at(-1);
  const at = (d) => {
    let i = 1;
    while (i < acc.length - 1 && acc[i] < d) i++;
    const t = (d - acc[i - 1]) / (acc[i] - acc[i - 1] || 1);
    // Snap to an existing vertex so connected roads keep sharing exact coordinates.
    if (t < 0.002) return line[i - 1];
    if (t > 0.998) return line[i];
    return [
      line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t,
      line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t,
    ];
  };
  const out = [];
  for (let c = 1; c < cuts.length; c++) {
    const [a, b] = [cuts[c - 1], cuts[c]];
    if (b - a < 1e-6) continue;
    const [da, db] = [a * total, b * total];
    const pts = [
      at(da),
      ...line.filter((_, i) => acc[i] > da + 1e-9 && acc[i] < db - 1e-9),
      at(db),
    ];
    const piece = { line: pts, bridge: false, tunnel: false, level: 0 };
    const mid = (a + b) / 2;
    for (const [[s, e], key, val] of rules) if (mid > s && mid < e) piece[key] = val;
    out.push(piece);
  }
  return out;
}

export async function fetchOverture(box, far, { log = () => {} } = {}) {
  const release = await latestRelease();
  log(`  Overture release ${release}`);
  const read = (type, cols, b = box) => readOverture(release, type, b, cols, log);
  const [water, land, use, infra, segments, buildings, parts] = await Promise.all([
    read('theme=base/type=water', ['class', 'names']),
    read('theme=base/type=land', ['class', 'names']),
    read('theme=base/type=land_use', ['class', 'names']),
    read('theme=base/type=infrastructure', ['class', 'names']),
    read('theme=transportation/type=segment', [
      'subtype',
      'class',
      'subclass',
      'names',
      'road_flags',
      'level_rules',
      'width_rules',
      'access_restrictions',
    ]),
    read(
      'theme=buildings/type=building',
      ['height', 'num_floors', 'min_height', 'names', 'class', 'has_parts', 'is_underground'],
      far,
    ),
    read(
      'theme=buildings/type=building_part',
      ['height', 'num_floors', 'min_height', 'building_id', 'is_underground'],
      far,
    ),
  ]);

  const f = { buildings: [], roads: [], water: [], areas: [], points: [], treeRows: [], release };
  const outlines = new Map(buildings.map((b) => [b.id, b]));
  const withParts = new Set(
    parts.filter((p) => outlines.has(p.building_id)).map((p) => p.building_id),
  );
  for (const b of buildings) {
    if (b.is_underground) continue;
    for (const rings of polysOf(b.geometry))
      f.buildings.push({
        rings,
        height: b.height,
        levels: b.num_floors,
        minHeight: b.min_height,
        cls: b.class ?? '',
        name: nameOf(b),
        part: false,
        outline: withParts.has(b.id),
      });
  }
  for (const p of parts) {
    if (p.is_underground) continue;
    const parent = outlines.get(p.building_id);
    if (!parent) continue;
    for (const rings of polysOf(p.geometry))
      f.buildings.push({
        rings,
        height: p.height ?? parent.height,
        levels: p.num_floors ?? parent.num_floors,
        minHeight: p.min_height,
        cls: parent.class ?? '',
        name: nameOf(parent),
        part: true,
        outline: false,
      });
  }
  for (const s of segments) {
    const rail = s.subtype === 'rail';
    if (s.subtype !== 'road' && !rail) continue;
    const oneway = (s.access_restrictions ?? []).some(
      (a) =>
        a.access_type === 'denied' &&
        a.when?.heading === 'backward' &&
        !a.when?.mode &&
        !a.when?.using,
    );
    for (const l of linesOf(s.geometry))
      for (const piece of splitByRules(l, s.road_flags, s.level_rules))
        f.roads.push({
          ...piece,
          cls: rail ? 'rail' : (s.class ?? 'unknown'),
          sub: s.subclass ?? '',
          name: nameOf(s),
          oneway,
          width: s.width_rules?.[0]?.value,
        });
  }
  for (const w of water) {
    const cls = w.class === 'swimming_pool' || w.class === 'reflecting_pool' ? 'pool' : w.class;
    for (const l of linesOf(w.geometry)) f.water.push({ cls, name: nameOf(w), line: l });
    for (const rings of polysOf(w.geometry)) f.water.push({ cls, name: nameOf(w), rings });
  }
  for (const a of [...use, ...land, ...infra.filter((i) => i.class === 'parking')]) {
    if (a.class === 'tree_row') f.treeRows.push(...linesOf(a.geometry));
    else if (a.class === 'tree' && a.geometry.type === 'Point')
      f.points.push({ kind: 'tree', at: a.geometry.coordinates });
    else
      for (const rings of polysOf(a.geometry))
        f.areas.push({ cls: a.class, name: nameOf(a), rings });
  }
  for (const i of infra)
    if (i.geometry.type === 'Point' && (i.class === 'street_lamp' || i.class === 'traffic_signals'))
      f.points.push({
        kind: i.class === 'street_lamp' ? 'lamp' : 'signal',
        at: i.geometry.coordinates,
      });
  return f;
}
