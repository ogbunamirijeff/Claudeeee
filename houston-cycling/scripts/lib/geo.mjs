// Projection, clipping and polygon helpers shared by every data source.
export const ORIGIN = { lat: 29.758, lon: -95.382 };
/** Playable area. Slightly larger than the requested box so White Oak Bayou trail and all of Hermann Park fit. */
export const BOX = { south: 29.713, north: 29.777, west: -95.415, east: -95.354 };
/** Wider box searched only for tall buildings, so Uptown and the Medical Center sit on the real horizon. */
export const FAR_BOX = { south: 29.695, north: 29.785, west: -95.475, east: -95.34 };

const R = 6378137;
const RAD = Math.PI / 180;
const KX = R * RAD * Math.cos(ORIGIN.lat * RAD);
const KZ = R * RAD;

/** Equirectangular: +x east, +z south, 1 unit = 1 metre. */
export const project = ([lon, lat]) => [(lon - ORIGIN.lon) * KX, -(lat - ORIGIN.lat) * KZ];
export const unproject = ([x, z]) => [x / KX + ORIGIN.lon, -z / KZ + ORIGIN.lat];

export function projectBox(b) {
  const [x0, z0] = project([b.west, b.north]);
  const [x1, z1] = project([b.east, b.south]);
  return { x0, z0, x1, z1 };
}

export function area(ring) {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++)
    a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  return a / 2;
}
export function centroid(ring) {
  let x = 0;
  let y = 0;
  for (const p of ring) {
    x += p[0];
    y += p[1];
  }
  return [x / ring.length, y / ring.length];
}
export function openRing(ring) {
  const a = ring[0];
  const b = ring.at(-1);
  return ring.length > 1 && a[0] === b[0] && a[1] === b[1] ? ring.slice(0, -1) : ring.slice();
}

/** Douglas-Peucker. */
export function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a];
    const dx = pts[b][0] - ax;
    const dy = pts[b][1] - ay;
    const len = Math.hypot(dx, dy);
    let best = tol;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const px = pts[i][0] - ax;
      const py = pts[i][1] - ay;
      const d = len < 1e-9 ? Math.hypot(px, py) : Math.abs(px * dy - py * dx) / len;
      if (d > best) {
        best = d;
        at = i;
      }
    }
    if (at > 0) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}
export function simplifyRing(ring, tol) {
  if (ring.length < 5) return ring;
  // Split at the vertex farthest from the start so both halves have a stable chord.
  let far = 1;
  let best = 0;
  ring.forEach((p, i) => {
    const d = Math.hypot(p[0] - ring[0][0], p[1] - ring[0][1]);
    if (d > best) {
      best = d;
      far = i;
    }
  });
  const a = simplify(ring.slice(0, far + 1), tol);
  const b = simplify([...ring.slice(far), ring[0]], tol);
  return [...a.slice(0, -1), ...b.slice(0, -1)];
}

/** Clip a polyline to a rectangle; returns zero or more pieces. */
export function clipLine(pts, r) {
  const out = [];
  let cur = null;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1];
    const [x1, y1] = pts[i];
    let t0 = 0;
    let t1 = 1;
    let ok = true;
    for (const [p, q] of [
      [x0 - x1, x0 - r.x0],
      [x1 - x0, r.x1 - x0],
      [y0 - y1, y0 - r.z0],
      [y1 - y0, r.z1 - y0],
    ]) {
      if (p === 0) {
        if (q < 0) ok = false;
      } else if (p < 0) t0 = Math.max(t0, q / p);
      else t1 = Math.min(t1, q / p);
    }
    if (!ok || t0 >= t1) {
      cur = null;
      continue;
    }
    const at = (t) =>
      t === 0 ? pts[i - 1] : t === 1 ? pts[i] : [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t];
    if (!cur || t0 > 0) out.push((cur = [at(t0)]));
    cur.push(at(t1));
    if (t1 < 1) cur = null;
  }
  return out;
}

/** Sutherland-Hodgman against a rectangle. */
export function clipRing(ring, r) {
  let pts = ring;
  for (const [axis, lim, sign] of [
    [0, r.x0, 1],
    [0, r.x1, -1],
    [1, r.z0, 1],
    [1, r.z1, -1],
  ]) {
    const next = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const da = (a[axis] - lim) * sign;
      const db = (b[axis] - lim) * sign;
      if (da >= 0) next.push(a);
      if (da >= 0 !== db >= 0) {
        const t = da / (da - db);
        next.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }
    pts = next;
    if (!pts.length) break;
  }
  return pts;
}
