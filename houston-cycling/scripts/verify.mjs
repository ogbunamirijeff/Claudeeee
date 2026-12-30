#!/usr/bin/env node
/**
 * End-to-end check in headless Chromium: rides the bike with real key presses, checks physics, and fails on any
 * console error. Needs Playwright with Chromium: `npx playwright install chromium` and `npm i --no-save playwright`.
 *
 *   npm run build && npm run verify -- [--shots=dir] [--dev]
 */
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer, preview } from 'vite';

const { chromium } = createRequire(import.meta.url)('playwright');
const arg = (k) =>
  process.argv.find((a) => a.startsWith(`--${k}`))?.split('=')[1] ??
  (process.argv.includes(`--${k}`) ? true : undefined);
const shots = arg('shots');
if (shots) mkdirSync(shots, { recursive: true });

const server = arg('dev')
  ? await (await createServer({ server: { port: 0 } })).listen()
  : await preview({ preview: { port: 0 } });
const url = server.resolvedUrls.local[0];
const browser = await chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});

let failed = 0;
const problems = [];
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail !== '' ? `  (${detail})` : ''}`);
};
async function open(query, viewport = { width: 1280, height: 720 }) {
  const page = await browser.newPage({ viewport });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('requestfailed', (r) => problems.push(`request failed: ${r.url()}`));
  page.on('console', (m) => {
    // Software GL reports its own read-back stalls when a screenshot is taken.
    if (['error', 'warning'].includes(m.type()) && !/GPU stall due to ReadPixels/.test(m.text()))
      problems.push(`${m.type()}: ${m.text()}`);
  });
  await page.goto(url + query);
  await page.waitForFunction(() => window.sim && !document.getElementById('hud').hidden, null, {
    timeout: 90_000,
  });
  return page;
}

async function mechanics() {
  // --- Deterministic: the frame loop is paused and time is advanced by hand while real keys are held down.
  const t0 = Date.now();
  const p = await open('?debug&paused&scale=1&help');
  console.log(`loaded in ${((Date.now() - t0) / 1000).toFixed(1)} s from ${url}`);
  const ev = (fn, a) => p.evaluate(fn, a);
  const state = () =>
    ev(() => {
      const { bike: b } = window.sim;
      return {
        x: b.x,
        y: b.y,
        z: b.z,
        h: b.heading,
        v: b.speed * 2.23694,
        st: b.stamina,
        lean: b.lean,
        d: b.distance,
        air: b.airborne,
        s: b.ground.surface,
      };
    });
  const run = (s) => ev((n) => window.sim.advance(n), s);
  const shot = async (name) => {
    await ev(() => {
      window.sim.render();
      window.sim.render();
    });
    if (shots) await p.screenshot({ path: `${shots}/${name}.png` });
  };
  const text = (id) => p.locator(`#${id}`).textContent();

  let s = await state();
  const spawn = await ev(() => {
    const { bike: b, net } = window.sim;
    return net.roads[b.ground.road]?.name;
  });
  check('spawns on the Buffalo Bayou trail', /Buffalo Bayou/.test(spawn), spawn);
  check(
    'spawn is inside Eleanor Tinsley Park',
    s.x > 130 && s.x < 639 && s.z > -469 && s.z < -252,
    `${s.x.toFixed(0)}, ${s.z.toFixed(0)}`,
  );
  const bearing = Math.atan2(1740 - s.x, -(-268 - s.z));
  check(
    'faces the Downtown skyline',
    Math.cos(s.h - bearing) > 0.86,
    `${((Math.acos(Math.cos(s.h - bearing)) * 180) / Math.PI).toFixed(0)} degrees off JPMorgan Chase Tower`,
  );
  await shot('1-spawn');

  // Long straight street for the speed runs.
  const strip = () =>
    ev(() => {
      const { net, bike } = window.sim;
      const at = net.nearest(-2100, 1697, (r) => r.name === 'Westheimer Road' && r.c === 'primary');
      const h = Math.sin(at.heading) < 0 ? at.heading + Math.PI : at.heading;
      bike.place(at.x, at.y, at.z, h);
      bike.stamina = 1;
    });
  await strip();
  await p.keyboard.down('w');
  await run(12);
  s = await state();
  check('cruises at a believable speed', s.v > 17 && s.v < 25, `${s.v.toFixed(1)} mph after 12 s`);
  const cruise = s.v;
  await p.keyboard.down('Shift');
  await run(4);
  s = await state();
  check(
    'sprint is faster and drains stamina',
    s.v > cruise + 5 && s.st < 0.6,
    `${s.v.toFixed(1)} mph, stamina ${s.st.toFixed(2)}`,
  );
  await p.keyboard.up('Shift');
  await run(6);
  const st = (await state()).st;
  check('stamina recharges', st > s.st + 0.2, st.toFixed(2));
  await p.keyboard.up('w');
  await p.keyboard.down('s');
  await run(3);
  await p.keyboard.up('s');
  s = await state();
  check('brakes to a stop, then paddles backwards', s.v < 0.5 && s.v > -4, `${s.v.toFixed(1)} mph`);

  for (const [key, sign] of [
    ['d', 1],
    ['ArrowLeft', -1],
  ]) {
    await strip();
    await ev(() => {
      window.sim.bike.speed = 7;
    });
    const h0 = (await state()).h;
    await p.keyboard.down(key);
    await run(0.45);
    await p.keyboard.up(key);
    s = await state();
    check(
      `${key} steers and leans ${sign > 0 ? 'right' : 'left'}`,
      (s.h - h0) * sign > 0.1 && s.lean * sign > 0.1,
      `turn ${(((s.h - h0) * 180) / Math.PI).toFixed(0)} deg, lean ${((s.lean * 180) / Math.PI).toFixed(0)} deg`,
    );
  }
  // Measured from the ridden arc with steering held over, not from the formula.
  const radius = {};
  for (const [name, v] of [
    ['slow', 3],
    ['fast', 9],
  ]) {
    await strip();
    await p.keyboard.down('d');
    radius[name] = await ev((speed) => {
      const { bike, advance } = window.sim;
      const hold = (s) => {
        for (let i = 0; i < s * 120; i++) {
          bike.speed = speed;
          advance(1 / 120);
        }
      };
      hold(0.6);
      const h = bike.heading,
        d = bike.distance;
      hold(0.3);
      return (bike.distance - d) / Math.abs(bike.heading - h);
    }, v);
    await p.keyboard.up('d');
  }
  check(
    'turning circle grows with speed',
    radius.fast > radius.slow * 4,
    `${radius.slow.toFixed(1)} m at 7 mph, ${radius.fast.toFixed(1)} m at 20 mph`,
  );

  // Kerb: ride square at the pavement with and without a hop.
  const kerb = async (hop) => {
    const ok = await ev(() => {
      const { net, bike, index, forest } = window.sim;
      const g = { y: 0, surface: '', road: -1 };
      for (const q of net.strips) {
        if (
          q.surface !== 'sidewalk' ||
          Math.hypot(q.bx - q.ax, q.bz - q.az) < 12 ||
          Math.hypot(q.ax + 1000, q.az - 1600) > 900
        )
          continue;
        const l = Math.hypot(q.bx - q.ax, q.bz - q.az);
        const mx = (q.ax + q.bx) / 2,
          mz = (q.az + q.bz) / 2;
        for (const s of [1, -1]) {
          const nx = (-(q.bz - q.az) / l) * s,
            nz = ((q.bx - q.ax) / l) * s;
          const line = [-5, -4, -3, -2].map(
            (d) => net.ground(mx + nx * d, mz + nz * d, 0.3, g).surface,
          );
          if (
            !line.every((k) => k === 'road') ||
            [-5, 0, 2, 4].some(
              (d) =>
                index.near(mx + nx * d, mz + nz * d, 1) || forest.hit(mx + nx * d, mz + nz * d, 1),
            )
          )
            continue;
          bike.place(mx - nx * 4.5, 0, mz - nz * 4.5, Math.atan2(nx, -nz));
          bike.speed = 6.5;
          return true;
        }
      }
      return false;
    });
    if (!ok) return null;
    if (hop) {
      await run(0.3);
      await p.keyboard.press('Space');
      await run(0.08);
    }
    const air = (await state()).air;
    await run(hop ? 0.4 : 0.75);
    return { v: (await state()).v, air };
  };
  const bump = await kerb(false);
  const clean = await kerb(true);
  check('Space gets the bike airborne', clean?.air === true);
  check(
    'kerb costs speed; a bunny hop clears it',
    bump && clean && clean.v > bump.v + 2.5,
    `${bump?.v.toFixed(1)} vs ${clean?.v.toFixed(1)} mph`,
  );

  // Walls.
  const wall = await ev(() => {
    const { bike, index, U } = window.sim;
    void U;
    const b = index.list.find((q) => q.y1 > 300);
    const [a, c] = b.ring;
    const mx = (a[0] + c[0]) / 2,
      mz = (a[1] + c[1]) / 2;
    const l = Math.hypot(c[0] - a[0], c[1] - a[1]);
    let nx = (c[1] - a[1]) / l,
      nz = -(c[0] - a[0]) / l;
    if (index.inside(mx + nx * 2, mz + nz * 2)) {
      nx = -nx;
      nz = -nz;
    }
    bike.place(mx + nx * 8, 0, mz + nz * 8, Math.atan2(-nx, nz));
    bike.speed = 10;
    window.sim.advance(2);
    return index.inside(bike.x, bike.z);
  });
  check('cannot ride through a tower', wall === false);

  // Falling in the water returns the rider to a path.
  await ev(() => {
    const { hf, bike } = window.sim;
    for (let x = -600; x < 600; x += 4)
      for (let z = -600; z < -300; z += 4)
        if (hf.riverDist(x, z) < 0) {
          bike.place(x, -9, z, 1);
          return;
        }
  });
  await run(0.2);
  const wet = (await state()).s;
  await run(1.5);
  s = await state();
  check('a swim ends back on dry land', wet === 'water' && s.s !== 'water', `${wet} to ${s.s}`);

  for (const [key, hood, street] of [
    ['1', 'Buffalo Bayou Park', /Buffalo Bayou/],
    ['2', 'Downtown', /Main Street/],
    ['3', 'Montrose', /Westheimer/],
    ['4', 'Hermann Park', /Hermann/],
  ]) {
    await p.keyboard.press(key);
    await shot(`2-preset-${key}`);
    const got = [await text('hood'), await text('street')];
    check(`preset ${key}`, got[0] === hood && street.test(got[1]), got.join(', '));
  }

  await p.keyboard.press('1');
  await p.keyboard.press('c');
  await shot('3-first-person');
  await p.keyboard.press('c');
  await p.keyboard.press('b');
  const dryHi = Number(await text('hi'));
  await p.keyboard.press('2');
  await p.keyboard.press('r');
  await ev(() => {
    for (let i = 0; i < 60; i++)
      window.sim.air.update(0.2, window.sim.camera, window.sim.camera.position);
  });
  await shot('4-storm-downtown');
  const wetNow = await ev(() => window.sim.U.uWet.value);
  const wetHi = Number(await text('hi'));
  check(
    'storm wets the streets and lowers the heat index',
    wetNow > 0.95 && wetHi < dryHi,
    `${dryHi} to ${wetHi}`,
  );

  // Cost per frame that does not depend on this machine's lack of a GPU.
  const perf = await ev(() => {
    const { sim } = window;
    const out = [];
    for (let i = 0; i < 4; i++) {
      sim.teleport(i);
      sim.render();
      sim.render();
      out.push({ calls: sim.renderer.info.render.calls, tris: sim.renderer.info.render.triangles });
    }
    sim.bike.speed = 8;
    const t = performance.now();
    sim.advance(20);
    return { out, ms: (performance.now() - t) / 1200, counts: sim.counts };
  });
  check('physics leaves room in a 16.7 ms frame', perf.ms < 1.5, `${perf.ms.toFixed(3)} ms`);
  console.log(
    '     draw calls / triangles with rain reflections on, per preset:',
    perf.out.map((o) => `${o.calls} / ${(o.tris / 1e6).toFixed(2)}M`).join(', '),
  );
  console.log('     scene:', JSON.stringify(perf.counts));
  await p.close();
}

async function trails() {
  // Follow a real trail with a simple autopilot to prove it is rideable end to end.
  const page = await open('?debug&paused&scale=0.5&help', { width: 640, height: 360 });
  const ride = await page.evaluate(() => {
    const { net, bike, hf, advance } = window.sim;
    void hf;
    const out = [];
    for (const name of [
      'Buffalo Bayou South Trail',
      'Buffalo Bayou North Trail',
      'White Oak Bayou Greenway',
      'M-K-T Trail',
    ]) {
      const parts = net.roads
        .filter((r) => r.name === name && !r.bridge)
        .sort((a, b) => b.nodes.length - a.nodes.length);
      const r = parts[0];
      if (!r) {
        out.push({ name, ok: false });
        continue;
      }
      const pts = r.nodes.map((n) => [net.x[n], net.z[n]]);
      bike.place(
        pts[0][0],
        net.y[r.nodes[0]],
        pts[0][1],
        Math.atan2(pts[1][0] - pts[0][0], -(pts[1][1] - pts[0][1])),
      );
      let i = 1,
        m = 0,
        t = 0,
        stuck = 0;
      while (i < pts.length && t < 1500) {
        const d = Math.hypot(pts[i][0] - bike.x, pts[i][1] - bike.z);
        if (d < 3.5) {
          i++;
          continue;
        }
        // Steering is keyboard-only in the game, so aim the bike directly and let physics do the rest.
        bike.heading = Math.atan2(pts[i][0] - bike.x, -(pts[i][1] - bike.z));
        bike.speed = Math.max(bike.speed, 0);
        const x0 = bike.x,
          z0 = bike.z;
        if (bike.speed < 5) bike.speed += 0.3;
        advance(1 / 60);
        t += 1 / 60;
        const step = Math.hypot(bike.x - x0, bike.z - z0);
        m += step;
        stuck = step < 0.002 ? stuck + 1 : 0;
        if (stuck > 60) break;
      }
      out.push({
        name,
        ok: i >= pts.length,
        m: Math.round(m),
        at: [Math.round(bike.x), Math.round(bike.z)],
      });
    }
    return out;
  });
  for (const r of ride)
    check(`rides ${r.name}`, r.ok, `${r.m} m${r.ok ? '' : `, stopped at ${r.at}`}`);
  await page.close();
}

async function realTime() {
  // --- Real time: the actual animation loop with keys held.
  const q = await open('?debug&scale=0.5', { width: 960, height: 540 });
  await q.keyboard.down('ArrowUp');
  await q.waitForTimeout(5000);
  await q.keyboard.up('ArrowUp');
  const live = await q.evaluate(() => ({
    v: window.sim.bike.speed,
    d: window.sim.bike.distance,
    mph: document.getElementById('mph').textContent,
  }));
  check(
    'live loop rides and updates the HUD',
    live.d > 3 && Number(live.mph) > 0,
    `${live.d.toFixed(0)} m, HUD ${live.mph} mph`,
  );
  await q.setViewportSize({ width: 390, height: 780 });
  await q.waitForTimeout(700);
  if (shots) await q.screenshot({ path: `${shots}/5-narrow.png` });
  await q.close();
}

try {
  // Separate pages, so they can run side by side; the real-time ride goes last to have the CPU to itself.
  await Promise.all([mechanics(), trails()]);
  await realTime();
  check(
    'no console errors, warnings or failed requests',
    problems.length === 0,
    problems.length || '',
  );
  for (const e of [...new Set(problems)].slice(0, 10)) console.log('     ' + e.slice(0, 400));
} finally {
  await browser.close();
  await (server.close?.() ?? new Promise((r) => server.httpServer.close(r)));
}
process.exit(failed ? 1 : 0);
