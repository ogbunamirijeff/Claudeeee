import type { Pt } from './data';

const KX = (6378137 * Math.PI * Math.cos((29.758 * Math.PI) / 180)) / 180;
const KZ = (6378137 * Math.PI) / 180;
/** Same projection as scripts/lib/geo.mjs. */
export const ll = (lat: number, lon: number): Pt => [(lon + 95.382) * KX, -(lat - 29.758) * KZ];
const ring = (...p: [number, number][]) => p.map(([a, b]) => ll(a, b));

/** Approximate neighbourhood outlines; the first match wins. */
const HOODS: [string, Pt[]][] = [
  [
    'Hermann Park',
    ring(
      [29.7236, -95.3905],
      [29.7243, -95.389],
      [29.7205, -95.383],
      [29.7168, -95.3808],
      [29.712, -95.3835],
      [29.7065, -95.392],
      [29.712, -95.3975],
    ),
  ],
  [
    'Buffalo Bayou Park',
    ring(
      [29.7643, -95.4085],
      [29.7643, -95.394],
      [29.7635, -95.386],
      [29.7638, -95.376],
      [29.7625, -95.3695],
      [29.7598, -95.3715],
      [29.7592, -95.38],
      [29.7588, -95.394],
      [29.7588, -95.4085],
    ),
  ],
  [
    'Downtown',
    ring(
      [29.7655, -95.3695],
      [29.7665, -95.3555],
      [29.7568, -95.3535],
      [29.7475, -95.3605],
      [29.7462, -95.3685],
      [29.7535, -95.3755],
      [29.7598, -95.3722],
    ),
  ],
  [
    'Midtown',
    ring(
      [29.7535, -95.3755],
      [29.7462, -95.3685],
      [29.7345, -95.3765],
      [29.7335, -95.3835],
      [29.7375, -95.3895],
      [29.7465, -95.3865],
      [29.7525, -95.3805],
    ),
  ],
  [
    'Museum District',
    ring(
      [29.7335, -95.399],
      [29.7345, -95.3765],
      [29.7205, -95.3795],
      [29.7243, -95.389],
      [29.7236, -95.3905],
      [29.7215, -95.3995],
    ),
  ],
  [
    'Fourth Ward',
    ring(
      [29.7588, -95.394],
      [29.7595, -95.373],
      [29.7535, -95.3755],
      [29.7525, -95.3805],
      [29.7505, -95.388],
      [29.7535, -95.394],
    ),
  ],
  [
    'Montrose',
    ring(
      [29.7588, -95.4095],
      [29.7588, -95.394],
      [29.7535, -95.394],
      [29.7505, -95.388],
      [29.7465, -95.3865],
      [29.7375, -95.3895],
      [29.7335, -95.384],
      [29.7335, -95.4095],
    ),
  ],
  [
    'Rice University',
    ring(
      [29.7215, -95.4105],
      [29.7215, -95.3995],
      [29.7236, -95.3905],
      [29.712, -95.3975],
      [29.71, -95.4105],
    ),
  ],
  [
    'Texas Medical Center',
    ring([29.712, -95.4105], [29.712, -95.3975], [29.7065, -95.392], [29.703, -95.4]),
  ],
  [
    'Museum District',
    ring([29.7335, -95.4095], [29.7335, -95.399], [29.7215, -95.3995], [29.7215, -95.4095]),
  ],
  [
    'River Oaks',
    ring([29.768, -95.44], [29.768, -95.4095], [29.7335, -95.4095], [29.7335, -95.44]),
  ],
  [
    'Upper Kirby',
    ring([29.7335, -95.44], [29.7335, -95.4095], [29.712, -95.4095], [29.712, -95.44]),
  ],
  [
    'Sixth Ward',
    ring([29.7705, -95.3845], [29.7705, -95.3705], [29.7625, -95.3695], [29.7635, -95.386]),
  ],
  [
    'Near Northside',
    ring(
      [29.8, -95.3695],
      [29.8, -95.34],
      [29.7665, -95.34],
      [29.7665, -95.3555],
      [29.7655, -95.3695],
    ),
  ],
  [
    'East Downtown',
    ring(
      [29.7665, -95.3555],
      [29.7665, -95.33],
      [29.74, -95.33],
      [29.7475, -95.3605],
      [29.7568, -95.3535],
    ),
  ],
  [
    'Third Ward',
    ring(
      [29.7475, -95.3605],
      [29.74, -95.33],
      [29.7, -95.33],
      [29.7, -95.375],
      [29.7205, -95.3795],
      [29.7345, -95.3765],
      [29.7462, -95.3685],
    ),
  ],
  [
    'Washington Avenue',
    ring([29.774, -95.44], [29.774, -95.3845], [29.7635, -95.386], [29.7643, -95.44]),
  ],
  ['The Heights', ring([29.8, -95.44], [29.8, -95.3695], [29.7705, -95.3705], [29.774, -95.44])],
];

function inside(x: number, z: number, r: Pt[]) {
  let v = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++)
    if (
      r[i][1] > z !== r[j][1] > z &&
      x < ((r[j][0] - r[i][0]) * (z - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]
    )
      v = !v;
  return v;
}
export const neighborhood = (x: number, z: number) =>
  HOODS.find(([, r]) => inside(x, z, r))?.[0] ?? 'Houston';

const DT = HOODS[2][1];
const MID = HOODS[3][1];
export const isDowntown = (x: number, z: number) => inside(x, z, DT);
export const isUrban = (x: number, z: number) =>
  inside(x, z, DT) || inside(x, z, MID) || neighborhood(x, z) === 'East Downtown';

export const L = {
  jpmorgan: ll(29.7604, -95.364),
  wells: ll(29.7584, -95.3683),
  bankOfAmerica: ll(29.76063, -95.36645),
  williams: ll(29.73725, -95.46135),
  tinsley: ll(29.7612, -95.3785),
  mecom: ll(29.72406, -95.39098),
};

export type Preset = { label: string; at: Pt; look: Pt; road: RegExp; classes: string[] };
/** Keys 1-4. Each snaps to the nearest matching real road and faces `look`. */
export const PRESETS: Preset[] = [
  {
    label: 'Buffalo Bayou Trail',
    at: [470, -315],
    look: L.jpmorgan,
    road: /Buffalo Bayou South Trail/i,
    classes: ['cycleway'],
  },
  {
    label: 'Main Street, Downtown',
    at: [1500, 330],
    look: [1816, -137],
    road: /^Main Street$/i,
    classes: ['secondary', 'tertiary', 'primary', 'residential'],
  },
  {
    label: 'Westheimer, Montrose',
    at: ll(29.7434, -95.3965),
    look: ll(29.7448, -95.387),
    road: /Westheimer/i,
    classes: ['secondary', 'primary', 'tertiary', 'residential'],
  },
  {
    label: 'Hermann Park Loop',
    at: [-740, 4500],
    look: [-690, 4900],
    road: /Hermann Park (Drive|Loop)/i,
    classes: ['cycleway', 'tertiary', 'secondary', 'residential', 'unclassified', 'service'],
  },
];
