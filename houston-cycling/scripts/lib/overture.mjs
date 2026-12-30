// Minimal Overture Maps reader: finds and downloads only the parquet row groups
// that intersect a bounding box, using HTTP range requests. No cloud account needed.
import { parquetMetadata, parquetReadObjects } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';

const BUCKET = 'https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com';

async function get(url, headers = {}, tries = 4) {
  for (let i = 0; ; i++) {
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      // Read the body inside the try: a reset mid-transfer must be retried too.
      return await res.arrayBuffer();
    } catch (err) {
      if (i + 1 >= tries) throw new Error(`${url}: ${err.cause?.message ?? err.message}`);
      await new Promise((r) => setTimeout(r, 500 * 2 ** i));
    }
  }
}
const getText = async (url) => new TextDecoder().decode(await get(url));

async function pool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}

export async function latestRelease() {
  const xml = await getText(`${BUCKET}/?list-type=2&prefix=release/&delimiter=/`);
  const all = [...xml.matchAll(/<Prefix>release\/([^/<]+)\/<\/Prefix>/g)].map((m) => m[1]).sort();
  if (!all.length) throw new Error('no Overture releases listed');
  return all.at(-1);
}

async function listFiles(release, type) {
  const files = [];
  let token = '';
  do {
    const q = token ? `&continuation-token=${encodeURIComponent(token)}` : '';
    const xml = await getText(`${BUCKET}/?list-type=2&prefix=release/${release}/${type}/${q}`);
    for (const m of xml.matchAll(/<Key>([^<]+\.parquet)<\/Key>.*?<Size>(\d+)<\/Size>/gs))
      files.push({ url: `${BUCKET}/${m[1]}`, size: Number(m[2]) });
    token = xml.match(/<NextContinuationToken>([^<]+)</)?.[1] ?? '';
  } while (token);
  return files;
}

const range = (url, start, end) => get(url, { Range: `bytes=${start}-${end - 1}` });

async function footer({ url, size }) {
  let tail = await range(url, Math.max(0, size - 2 ** 20), size);
  const need = new DataView(tail).getUint32(tail.byteLength - 8, true) + 8;
  if (need > tail.byteLength) tail = await range(url, size - need, size);
  return parquetMetadata(tail);
}

/** Row ranges in a file whose bbox statistics intersect `box`. */
function matchingGroups(meta, box) {
  const hits = [];
  let row = 0;
  for (const rg of meta.row_groups) {
    const n = Number(rg.num_rows);
    const s = {};
    for (const c of rg.columns) {
      const p = c.meta_data?.path_in_schema;
      if (p?.[0] === 'bbox') s[p[1]] = c.meta_data.statistics;
    }
    const lo = (k) => s[k]?.min_value ?? s[k]?.min ?? -Infinity;
    const hi = (k) => s[k]?.max_value ?? s[k]?.max ?? Infinity;
    if (
      lo('xmin') <= box.east &&
      hi('xmax') >= box.west &&
      lo('ymin') <= box.north &&
      hi('ymax') >= box.south
    )
      hits.push({ rowStart: row, rowEnd: row + n });
    row += n;
  }
  return hits;
}

/**
 * Read every feature of an Overture type (e.g. `theme=base/type=water`) in `box`.
 * Geometry is decoded to GeoJSON by hyparquet.
 */
export async function readOverture(release, type, box, columns, log = () => {}) {
  const files = await listFiles(release, type);
  if (!files.length) throw new Error(`no files for ${type} in ${release}`);
  const work = (
    await pool(files, 24, async (file) => {
      const meta = await footer(file);
      return matchingGroups(meta, box).map((g) => ({ file, meta, ...g }));
    })
  ).flat();
  log(`  ${type}: ${files.length} files, ${work.length} matching row groups`);
  const rows = await pool(work, 6, async ({ file, meta, rowStart, rowEnd }) => {
    const buf = { byteLength: file.size, slice: (s, e = file.size) => range(file.url, s, e) };
    const got = await parquetReadObjects({
      file: buf,
      metadata: meta,
      compressors,
      rowStart,
      rowEnd,
      columns: ['id', 'bbox', 'geometry', ...columns],
    });
    return got.filter(
      ({ bbox: b }) =>
        b.xmin <= box.east && b.xmax >= box.west && b.ymin <= box.north && b.ymax >= box.south,
    );
  });
  return rows.flat();
}
