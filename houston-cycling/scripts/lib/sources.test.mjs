import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encode } from './encode.mjs';
import { BOX, ORIGIN, clipLine, project, unproject } from './geo.mjs';
import { fromOverpass, stitch } from './overpass.mjs';
import { splitByRules } from './overture-source.mjs';

const unpack = (a, from = 0) => {
  const out = [];
  let x = 0;
  let z = 0;
  for (let i = from; i < a.length; i += 2) out.push([(x += a[i]) / 10, (z += a[i + 1]) / 10]);
  return out;
};
const g = (...p) => p.map(([lat, lon]) => ({ lat, lon }));

test('projection is metric, centred, and round-trips', () => {
  assert.deepEqual(project([ORIGIN.lon, ORIGIN.lat]).map(Math.abs), [0, 0]);
  // One arc-minute of latitude is about 1855 m on the mean sphere used here; north is -z.
  assert.ok(Math.abs(project([ORIGIN.lon, ORIGIN.lat + 1 / 60])[1] + 1855.3) < 1);
  const [lon, lat] = unproject(project([-95.364, 29.7604]));
  assert.ok(Math.abs(lon + 95.364) < 1e-9 && Math.abs(lat - 29.7604) < 1e-9);
});

test('clipLine splits a line that leaves and re-enters the box', () => {
  const r = { x0: 0, z0: 0, x1: 10, z1: 10 };
  const parts = clipLine(
    [
      [-5, 5],
      [5, 5],
      [5, 15],
      [8, 15],
      [8, 5],
    ],
    r,
  );
  assert.equal(parts.length, 2);
  assert.deepEqual(parts[0], [
    [0, 5],
    [5, 5],
    [5, 10],
  ]);
  assert.deepEqual(parts[1], [
    [8, 10],
    [8, 5],
  ]);
});

test('multipolygon members are stitched regardless of direction', () => {
  const rings = stitch([
    [
      [0, 0],
      [1, 0],
    ],
    [
      [1, 1],
      [1, 0],
    ],
    [
      [1, 1],
      [0, 1],
      [0, 0],
    ],
  ]);
  assert.equal(rings.length, 1);
  assert.deepEqual(rings[0][0], rings[0].at(-1));
  assert.equal(rings[0].length, 5);
});

test('Overture bridge ranges become separate pieces that share vertices', () => {
  const line = [
    [-95.38, 29.75],
    [-95.38, 29.751],
    [-95.38, 29.752],
    [-95.38, 29.753],
  ];
  const p = splitByRules(
    line,
    [{ values: ['is_bridge'], between: [1 / 3, 2 / 3] }],
    [{ value: 1, between: [1 / 3, 2 / 3] }],
  );
  assert.deepEqual(
    p.map((q) => [q.bridge, q.level]),
    [
      [false, 0],
      [true, 1],
      [false, 0],
    ],
  );
  assert.deepEqual(p[0].line.at(-1), line[1]);
  assert.deepEqual(p[1].line, [line[1], line[2]]);
  assert.equal(splitByRules(line, null, null).length, 1);
});

test('Overpass elements convert to features and encode', () => {
  const f = fromOverpass([
    {
      type: 'way',
      id: 1,
      tags: { building: 'office', 'building:levels': '10', name: 'Test Tower' },
      geometry: g(
        [29.7601, -95.3641],
        [29.7601, -95.3637],
        [29.7605, -95.3637],
        [29.7605, -95.3641],
        [29.7601, -95.3641],
      ),
    },
    { type: 'way', id: 1, tags: { building: 'office' }, geometry: [] }, // duplicate id from an overlapping query
    {
      type: 'way',
      id: 2,
      tags: { building: 'yes', height: '100 ft' },
      geometry: g(
        [29.759, -95.366],
        [29.759, -95.3655],
        [29.7594, -95.3655],
        [29.7594, -95.366],
        [29.759, -95.366],
      ),
    },
    {
      type: 'way',
      id: 3,
      tags: { highway: 'cycleway', name: 'Buffalo Bayou Trail', bridge: 'yes', layer: '1' },
      geometry: g([29.761, -95.38], [29.761, -95.379]),
    },
    {
      type: 'way',
      id: 4,
      tags: { highway: 'primary_link', oneway: 'yes' },
      geometry: g([29.761, -95.38], [29.762, -95.38]),
    },
    {
      type: 'way',
      id: 5,
      tags: { highway: 'footway', footway: 'sidewalk' },
      geometry: g([29.761, -95.38], [29.762, -95.38]),
    },
    {
      type: 'relation',
      id: 6,
      tags: { type: 'multipolygon', natural: 'water', water: 'river' },
      members: [
        { type: 'way', role: 'outer', geometry: g([29.762, -95.38], [29.762, -95.37]) },
        {
          type: 'way',
          role: 'outer',
          geometry: g([29.7625, -95.38], [29.7625, -95.37], [29.762, -95.37]),
        },
        { type: 'way', role: 'outer', geometry: g([29.7625, -95.38], [29.762, -95.38]) },
      ],
    },
    {
      type: 'way',
      id: 7,
      tags: { leisure: 'park', name: 'Eleanor Tinsley Park' },
      geometry: g([29.76, -95.38], [29.76, -95.376], [29.762, -95.376], [29.76, -95.38]),
    },
    { type: 'node', id: 8, tags: { natural: 'tree' }, lat: 29.761, lon: -95.378 },
    { type: 'node', id: 9, tags: { highway: 'street_lamp' }, lat: 29.761, lon: -95.377 },
  ]);
  const d = encode(f, BOX, { source: 'test' });
  assert.equal(d.buildings.length, 2);
  const tower = d.buildings.find((b) => d.names[b[3]] === 'Test Tower');
  assert.equal(tower[0], 350); // 10 levels at 3.4 m plus a metre of parapet, in decimetres
  assert.equal(d.buildings.find((b) => b !== tower)[0], 305); // feet are converted
  assert.equal(d.roads.length, 2); // pavement ways are generated, not imported
  const trail = d.roads.find((r) => r.c === 'cycleway');
  assert.equal(trail.b, 1);
  assert.equal(trail.l, 1);
  const [x, z] = unpack(trail.p)[0];
  assert.ok(Math.abs(x - 193) < 1 && Math.abs(z + 334) < 1);
  assert.equal(d.roads.find((r) => r.c === 'link').o, 1);
  assert.equal(d.water[0].k, 'river');
  assert.equal(d.areas[0].park, 1);
  assert.equal(d.trees.length, 2);
  assert.equal(d.lamps.length, 2);
});
