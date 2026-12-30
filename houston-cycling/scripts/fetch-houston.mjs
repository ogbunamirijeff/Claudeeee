#!/usr/bin/env node
/**
 * Builds public/data/houston.json from OpenStreetMap data.
 *
 *   node scripts/fetch-houston.mjs                 Overpass, then Overture Maps, then (only if no file exists) fallback
 *   node scripts/fetch-houston.mjs --source=overpass|overture|fallback
 *   node scripts/fetch-houston.mjs --out=other.json
 */
import { existsSync, mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encode } from './lib/encode.mjs';
import { BOX, FAR_BOX } from './lib/geo.mjs';
import { fetchOverpass } from './lib/overpass.mjs';

const arg = (k) =>
  process.argv
    .find((a) => a.startsWith(`--${k}=`))
    ?.split('=')
    .slice(1)
    .join('=');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = arg('out') ? resolve(arg('out')) : resolve(root, 'public/data/houston.json');
const only = arg('source');
const log = (m) => console.log(m);

const sources = {
  async overpass() {
    const f = await fetchOverpass(BOX, FAR_BOX, { log });
    return encode(f, BOX, { source: 'OpenStreetMap via Overpass API' });
  },
  async overture() {
    // Loaded lazily: only this source needs the parquet dev-dependencies.
    const { fetchOverture } = await import('./lib/overture-source.mjs');
    const f = await fetchOverture(BOX, FAR_BOX, { log });
    return encode(f, BOX, { source: 'Overture Maps (OpenStreetMap-derived)', release: f.release });
  },
  async fallback() {
    const { generateFallback } = await import('./lib/fallback.mjs');
    return encode(generateFallback(), BOX, {
      source: 'Generated fallback',
      note: 'Approximate: real coordinates for main features, procedural blocks and buildings.',
    });
  },
};
if (only && !sources[only]) {
  console.error(`Unknown --source=${only}. Use one of: ${Object.keys(sources).join(', ')}`);
  process.exit(2);
}

for (const name of only ? [only] : Object.keys(sources)) {
  if (name === 'fallback' && !only && existsSync(out)) {
    console.error(
      `\nNo live source reachable. Keeping the existing ${out}.\nUse --source=fallback to overwrite it with generated data.`,
    );
    process.exit(1);
  }
  try {
    log(`Source: ${name}`);
    const data = await sources[name]();
    if (data.buildings.length < 500 || data.roads.length < 100 || !data.water.length)
      throw new Error(
        `result looks incomplete (${data.buildings.length} buildings, ${data.roads.length} roads)`,
      );
    mkdirSync(dirname(out), { recursive: true });
    // Write then rename, so an interrupted run never leaves half a file.
    writeFileSync(`${out}.tmp`, JSON.stringify(data));
    renameSync(`${out}.tmp`, out);
    log(
      `Wrote ${out} (${(statSync(out).size / 1e6).toFixed(1)} MB): ${data.buildings.length} buildings, ${data.far.length} distant towers, ` +
        `${data.roads.length} road pieces, ${data.water.length} water bodies, ${data.areas.length} areas, ${data.trees.length / 2} mapped trees`,
    );
    process.exit(0);
  } catch (err) {
    console.error(`  ${name} failed: ${err.message}`);
  }
}
process.exit(1);
