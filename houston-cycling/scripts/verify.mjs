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

  // The riding checks need an empty road.
  await ev(() => void (window.sim.crowd.enabled = false));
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
    sim.crowd.enabled = true;
    for (let i = 0; i < 4; i++) {
      sim.teleport(i);
      sim.advance(0.05);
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
  await page.evaluate(() => void (window.sim.crowd.enabled = false));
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

async function people() {
  const page = await open('?debug&paused&scale=0.5&help', { width: 640, height: 360 });
  // The rider's hands and feet must stay on the bike through every blend of clips.
  const fit = await page.evaluate(() => {
    const { rider, bike, crowd } = window.sim;
    crowd.enabled = false;
    const P = (n) => {
      const v = rider.body.bone(n).matrixWorld.elements;
      return [v[12], v[13], v[14]];
    };
    const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    let foot = 0;
    let hand = 0;
    let nan = false;
    const V = rider.root.position.constructor;
    const states = [
      { speed: 7 },
      { speed: 9, sprinting: true },
      { speed: 6, braking: true },
      { speed: 5, airborne: true },
      { speed: 3, steer: 0.5, lean: 0.35 },
      { speed: 3, steer: -0.5, lean: -0.35 },
    ];
    // Start already rolling: at a stop the left foot is meant to be on the ground.
    Object.assign(bike, { speed: 5, resting: false });
    for (let i = 0; i < 60; i++) rider.update(bike, false, 1 / 60);
    const each = [];
    const spine = () => rider.body.bone('spine').quaternion.toArray();
    let drift = 0;
    for (const st of states) {
      let worst = 0;
      Object.assign(
        bike,
        { sprinting: false, braking: false, airborne: false, resting: false, steer: 0, lean: 0 },
        st,
      );
      bike.view.lean = bike.lean;
      for (let i = 0; i < 120; i++) {
        // The second half coasts with the cranks still, where corrections could pile up.
        if (i < 60) bike.crank += 0.17;
        rider.update(bike, false, 1 / 60);
        rider.root.updateMatrixWorld(true);
        for (const [k, side] of [
          [0, 'R'],
          [1, 'L'],
        ]) {
          const toe = P(`toe${side}`);
          const ped = rider.pedals[k].getWorldPosition(new V()).toArray();
          foot = Math.max(foot, gap(toe, ped));
          const grip = rider.fork.localToWorld(new V(k ? -0.265 : 0.265, 0.12, -0.06)).toArray();
          const h = gap(P(`hand${side}`), grip);
          worst = Math.max(worst, h);
          hand = Math.max(hand, h);
          nan ||= toe.some(Number.isNaN);
        }
      }
      each.push(worst.toFixed(3));
      const a = spine();
      for (let i = 0; i < 30; i++) rider.update(bike, false, 1 / 60);
      drift = Math.max(drift, ...spine().map((q, i) => Math.abs(q - a[i])));
    }
    // Which way the right pedal moves when it is at the top.
    Object.assign(bike, { steer: 0, lean: 0, airborne: false, speed: 6, crank: -Math.PI / 2 });
    rider.update(bike, false, 1 / 60);
    const z0 = rider.pedals[0].position.z;
    const top = rider.pedals[0].position.y;
    bike.crank += 0.2;
    rider.update(bike, false, 1 / 60);
    return { drift, each, foot, hand, nan, forward: rider.pedals[0].position.z < z0 && top > 0.4 };
  });
  if (fit.hand >= 0.125) console.log('     wrist gap per pose:', fit.each.join(', '));
  check(
    'feet stay on the pedals in every pose',
    !fit.nan && fit.foot < 0.07,
    `ball of foot within ${(fit.foot * 100).toFixed(1)} cm`,
  );
  check(
    'hands stay on the grips in every pose',
    fit.hand < 0.125,
    `wrist within ${(fit.hand * 100).toFixed(1)} cm of the grip centre`,
  );
  check('a held pose does not drift', fit.drift < 0.01, fit.drift.toFixed(4));
  check('pedals go over the top and forward', fit.forward);

  const crowd = await page.evaluate(() => {
    const { sim } = window;
    const { crowd: c, bike, net } = sim;
    c.enabled = true;
    const out = { counts: [], lost: 0, skate: 0, inside: 0 };
    for (let i = 0; i < 4; i++) {
      sim.teleport(i);
      sim.advance(0.1);
      out.counts.push(c.agents.filter((a) => a.active).length);
      const before = c.agents.map((a) => [a.x, a.z, a.active]);
      for (let k = 0; k < 20; k++) sim.advance(1);
      out.moved = c.agents.filter(
        (a, j) =>
          a.active && before[j][2] && Math.hypot(a.x - before[j][0], a.z - before[j][1]) > 8,
      ).length;
      for (const a of c.agents) {
        if (!a.active) continue;
        const g = net.ground(a.x, a.z, a.y, { y: 0, surface: '', road: a.route.road });
        if (Math.abs(g.y - a.y) > 0.3) out.lost++;
        if (sim.index.inside(a.x, a.z, a.y + 1)) out.inside++;
      }
    }
    // Foot skating: while a walker's foot is planted it should not slide along the ground.
    sim.teleport(0);
    sim.advance(1);
    const w = c.agents.find(
      (a) => a.active && a.body && a.speed > 1 && a.speed < 2 && a.dodgeFor === 0,
    );
    if (w) {
      let prev = null;
      let sum = 0;
      let n = 0;
      for (let k = 0; k < 90; k++) {
        sim.advance(1 / 60);
        w.fresh = true;
        c.draw({ position: { x: w.x, z: w.z } });
        const t = w.body.bone('toeR').matrixWorld.elements;
        const y = t[13] - w.y;
        if (prev && y < 0.036 && prev[2] < 0.036) {
          sum += Math.hypot(t[12] - prev[0], t[14] - prev[1]) * 60;
          n++;
        }
        prev = [t[12], t[14], y];
      }
      out.skate = n ? sum / n : -1;
      out.pace = w.speed;
    }
    // The bell clears the way.
    bike.place(bike.x, bike.y, bike.z, bike.heading);
    const a = c.agents.find((q) => q.active && q.body);
    a.x = bike.x + Math.sin(bike.heading) * 15;
    a.z = bike.z - Math.cos(bike.heading) * 15;
    out.heard = c.bell(bike);
    out.dodges = a.dodgeFor > 0;
    // Riding into someone stops the bike rather than passing through.
    sim.teleport(0);
    sim.advance(0.05);
    const b = c.agents.find((q) => q.active && q.body);
    Object.assign(b, {
      loiter: true,
      x: bike.x + Math.sin(bike.heading) * 6,
      z: bike.z - Math.cos(bike.heading) * 6,
      y: bike.y,
      speed: 0,
    });
    bike.speed = 7;
    let closest = 9;
    for (let k = 0; k < 90; k++) {
      sim.advance(1 / 60);
      closest = Math.min(closest, Math.hypot(b.x - bike.x, b.z - bike.z));
    }
    out.closest = closest;
    // Storm sends people home.
    sim.teleport(0);
    sim.U.uRain.value = 1;
    for (let k = 0; k < 90; k++) c.update(1, bike, 1);
    out.rain = c.agents.filter((q) => q.active).length;
    sim.U.uRain.value = 0;
    // Cost of a full crowd on the CPU.
    sim.teleport(0);
    sim.advance(0.1);
    const t0 = performance.now();
    for (let k = 0; k < 120; k++) {
      c.update(1 / 60, bike, 0);
      c.draw(sim.camera);
      sim.rider.update(bike, false, 1 / 60);
    }
    out.ms = (performance.now() - t0) / 120;
    return out;
  });
  check(
    'every start point has people around',
    crowd.counts.every((n) => n >= 9),
    crowd.counts.join(', '),
  );
  check(
    'people walk their routes on the ground, not through buildings',
    crowd.moved >= 5 && crowd.lost <= 1 && crowd.inside === 0,
    `${crowd.moved} moved on, ${crowd.lost} off the ground, ${crowd.inside} inside walls`,
  );
  check(
    'planted feet do not skate',
    crowd.skate >= 0 && crowd.skate < crowd.pace * 0.3,
    `${crowd.skate.toFixed(2)} m/s slip at ${crowd.pace?.toFixed(2)} m/s`,
  );
  check(
    'the bell makes people step aside',
    crowd.heard > 0 && crowd.dodges,
    `${crowd.heard} heard it`,
  );
  check(
    'cannot ride through a person',
    crowd.closest > 0.5,
    `${crowd.closest.toFixed(2)} m apart at closest`,
  );
  check('rain thins the crowd', crowd.rain <= 7, `${crowd.rain} left`);
  check(
    'animation leaves room in a 16.7 ms frame',
    crowd.ms < 5,
    `${crowd.ms.toFixed(2)} ms for the rider and the crowd`,
  );
  if (shots) {
    await page.setViewportSize({ width: 1280, height: 720 });
    // The paused page redraws only when told to, so wait for the resize to land first.
    await page.waitForFunction(() => window.sim.renderer.domElement.width === 640);
    const drawn = await page.evaluate(() => {
      const { sim } = window;
      sim.teleport(0);
      sim.advance(1);
      const a = sim.crowd.agents
        .filter((q) => q.active && q.body)
        .sort(
          (p, q) =>
            Math.hypot(p.x - sim.bike.x, p.z - sim.bike.z) -
            Math.hypot(q.x - sim.bike.x, q.z - sim.bike.z),
        )[0];
      sim.look([a.x + 2.6, a.y + 1.5, a.z + 2.2], [a.x, a.y + 0.95, a.z], 45);
      sim.render();
      sim.render();
      const gl = sim.renderer.getContext();
      const px = new Uint8Array(4 * 640);
      gl.readPixels(0, 180, 640, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return new Set(px).size;
    });
    check('the close-up of a walker is drawn', drawn > 20);
    await page.screenshot({ path: `${shots}/6-walker.png` });
  }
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
  await Promise.all([mechanics(), trails(), people()]);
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
