import '@fontsource/barlow-condensed/500.css';
import '@fontsource/barlow-condensed/600.css';
import './style.css';
import * as THREE from 'three';
import { Atmosphere } from './atmosphere';
import { Sound } from './audio';
import { Bike } from './bike';
import { BuildingIndex, buildBuildings, openPassages } from './buildings';
import { loadCity } from './data';
import { buildTerrain, buildWater, coverTexture } from './ground';
import { Weather, heatIndex, heatLevel } from './heat';
import { HeightField, WATER_Y } from './heightfield';
import { buildLandmarks, reservedSites } from './landmarks';
import { U, roadMaterial } from './materials';
import { Minimap } from './minimap';
import { Network } from './network';
import { PRESETS, isDowntown, neighborhood } from './places';
import { Rider } from './rider';
import { Crowd } from './crowd';
import { loadPeople } from './people';
import { buildRoads } from './roadmesh';
import { Forest, buildLamps, buildSignals } from './scatter';
import { type Culled, GeoBuf, Tiles, clamp, damp } from './util';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);

async function step(label: string, frac: number) {
  $('step').textContent = label;
  $('bar').style.width = `${Math.round(frac * 100)}%`;
  // Two frames so the browser really paints before the next blocking stage; the timer covers hidden tabs.
  await new Promise<void>((r) => {
    const t = setTimeout(r, 120);
    requestAnimationFrame(() => requestAnimationFrame(() => (clearTimeout(t), r())));
  });
}

async function start() {
  const canvas = $<HTMLCanvasElement>('view');
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.info.autoReset = false;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(62, 1, 0.12, 16000);

  const people = loadPeople(`${import.meta.env.BASE_URL}models/people.glb`);
  // Awaited later; this keeps an early failure from being reported twice.
  people.catch(() => {});
  const city = await loadCity(params.get('data') ?? `${import.meta.env.BASE_URL}data/houston.json`);
  await step('Carving the bayous', 0.2);
  const hf = new HeightField(city.bounds);
  hf.carve(city);
  await step('Laying out streets and trails', 0.32);
  const net = new Network(city, hf);
  const culled: Culled[] = [];
  const roadTiles = new Tiles(420, () => new GeoBuf());
  buildRoads(net, hf, roadTiles, isDowntown);
  const roadMat = roadMaterial();
  const roadMeshes: THREE.Object3D[] = [];
  for (const t of roadTiles.map.values()) {
    const m = new THREE.Mesh(t.item.build(), roadMat);
    m.castShadow = m.receiveShadow = true;
    scene.add(m);
    roadMeshes.push(m);
    culled.push({ obj: m, x: t.x, z: t.z, range: 3200 });
  }
  await step('Shaping the ground', 0.5);
  coverTexture(city);
  buildTerrain(hf, scene, culled);
  const water = buildWater(city, scene);
  await step('Raising buildings', 0.62);
  const index = new BuildingIndex();
  openPassages(city.buildings, net);
  const built = buildBuildings(
    city.buildings,
    city.far,
    hf,
    index,
    reservedSites(city),
    scene,
    culled,
  );
  const free = (x: number, z: number, r: number) => {
    for (let a = 0; a < 6.3; a += 0.8) {
      const px = x + Math.cos(a) * r;
      const pz = z + Math.sin(a) * r;
      if (index.inside(px, pz) || net.covered(px, pz, hf.at(px, pz), 0.4, -5) || hf.isWet(px, pz))
        return false;
    }
    return hf.at(x, z) > -4.6;
  };
  const landmarks = buildLandmarks(
    city,
    hf,
    index,
    built.material,
    water.material as THREE.Material,
    scene,
    free,
  );
  await step('Planting live oaks', 0.78);
  const forest = new Forest(city, hf, net, index);
  forest.plant();
  forest.build(scene, culled);
  const lamps = buildLamps(city, hf, net, index, scene, culled);
  const signals = buildSignals(city, hf, net, index, scene, culled);
  await step('Pumping up the tyres', 0.92);
  await document.fonts.load('600 40px "Barlow Condensed"');

  const air = new Atmosphere(renderer, scene);
  const sound = new Sound();
  const weather = new Weather();
  const cast = await people;
  const rider = new Rider(cast);
  scene.add(rider.root);
  const crowd = new Crowd(cast, net, index, scene);
  const map = new Minimap($<HTMLCanvasElement>('map'), city, net);

  let toastTimer = 0;
  const toast = (msg: string, ms = 2200) => {
    $('toast').textContent = msg;
    $('toast').classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => $('toast').classList.remove('on'), ms);
  };

  let shake = 0;
  let sunk = 0;
  const bike = new Bike(net, index, forest, city.bounds, (e, k) => {
    if (e === 'splash') {
      if (!sunk) {
        sunk = 1.1;
        sound.splash();
        toast('Into the bayou! Back to the trail');
      }
      return;
    }
    if (e === 'hop') return;
    sound.thud(k);
    shake = Math.max(shake, k * (e === 'crash' ? 1 : 0.45));
  });
  air.onThunder = (d) => sound.thunder(d);

  let first = false;
  const camPos = new THREE.Vector3();
  const camLook = new THREE.Vector3();
  let camSnap = true;

  const teleport = (i: number) => {
    const p = PRESETS[i];
    const [tx, tz] = p.at;
    const spot =
      net.nearest(tx, tz, (r) => p.road.test(r.name) && p.classes.includes(r.c)) ??
      net.nearest(tx, tz, (r) => r.c !== 'crosswalk' && r.c !== 'rail' && r.c !== 'motorway')!;
    // Face along the path, toward the landmark.
    const want = Math.atan2(p.look[0] - spot.x, -(p.look[1] - spot.z));
    let h = spot.heading;
    if (Math.cos(h - want) < 0) h += Math.PI;
    // Ride on the right-hand side of streets.
    const o = spot.road.foot ? 0.4 : spot.road.oneway ? 0 : spot.road.w * 0.3;
    bike.place(spot.x + Math.cos(h) * o, spot.y, spot.z + Math.sin(h) * o, h);
    camSnap = true;
    sunk = 0;
    crowd.reset();
    toast(p.label);
  };
  const recover = () => {
    const s = net.nearest(bike.x, bike.z, (r) => !/crosswalk|rail|motorway|link/.test(r.c));
    if (!s) return;
    bike.place(
      s.x,
      s.y,
      s.z,
      Math.cos(s.heading - bike.heading) < 0 ? s.heading + Math.PI : s.heading,
    );
    camSnap = true;
    sunk = 0;
  };

  // Input.
  const down = new Set<string>();
  const GAME_KEYS =
    /^(Arrow(Up|Down|Left|Right)|Space|Key[WASDCBRXMH]|Shift(Left|Right)|Digit[1-4])$/;
  const toggleRain = () => {
    air.setRain(!air.raining);
    toast(air.raining ? 'Gulf Coast storm rolling in' : 'Storm clearing');
  };
  const help = $('help');
  addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || !GAME_KEYS.test(e.code)) return;
    e.preventDefault();
    sound.unlock();
    if (e.repeat) return;
    down.add(e.code);
    if (e.code === 'Space') bike.hop();
    else if (e.code === 'KeyC') {
      first = !first;
      camSnap = true;
    } else if (e.code === 'KeyB') {
      sound.bell();
      rider.ring();
      crowd.bell(bike);
    } else if (e.code === 'KeyR') toggleRain();
    else if (e.code === 'KeyX') recover();
    else if (e.code === 'KeyH') help.classList.toggle('off');
    else if (e.code === 'KeyM') {
      sound.setMuted(!sound.muted);
      toast(sound.muted ? 'Sound off' : 'Sound on');
    } else if (e.code.startsWith('Digit')) teleport(Number(e.code[5]) - 1);
  });
  addEventListener('keyup', (e) => down.delete(e.code));
  addEventListener('blur', () => down.clear());
  addEventListener('pointerdown', () => sound.unlock());
  const held = (...k: string[]) => (k.some((c) => down.has(c)) ? 1 : 0);

  PRESETS.forEach((p, i) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.innerHTML = `<kbd>${i + 1}</kbd>`;
    b.append(p.label);
    b.addEventListener('click', () => {
      teleport(i);
      b.blur();
    });
    li.append(b);
    $('presets').append(li);
  });
  const heat = $('heat');
  heat.addEventListener('click', async () => {
    heat.blur();
    if (weather.isLive) {
      weather.simulate();
      return;
    }
    toast('Checking Houston weather');
    toast(
      (await weather.goLive())
        ? 'Showing live Houston conditions'
        : 'Live weather unavailable. Staying simulated',
    );
  });
  $('credit').textContent = `Map data ${city.meta.attribution}`;

  // Resolution adapts to hold 60 FPS.
  let scale = Math.min(window.devicePixelRatio || 1, 2);
  const fixed = Number(params.get('scale'));
  if (fixed > 0) scale = fixed;
  const resize = () => {
    renderer.setPixelRatio(scale);
    renderer.setSize(innerWidth, innerHeight, false);
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
  };
  addEventListener('resize', resize);
  resize();

  teleport(0);
  $('toast').classList.remove('on');

  const text = (id: string, v: string) => {
    const el = $(id);
    if (el.textContent !== v) el.textContent = v;
  };
  let hudAt = 0;
  let clock = 0;
  let slow = 0;
  let quick = 0;
  let avg = 1 / 60;
  let mode: 'auto' | 'free' = 'auto';

  const placeCamera = (dt: number) => {
    const v = bike.view;
    const sin = Math.sin(v.heading);
    const cos = Math.cos(v.heading);
    shake = Math.max(0, shake - dt * 2.4);
    const jig = shake * shake * 0.09;
    const jx = Math.sin(clock * 71) * jig;
    const jy = Math.cos(clock * 83) * jig;
    let fov: number;
    if (first) {
      rider.root.updateMatrixWorld(true);
      rider.eye.getWorldPosition(camPos);
      camPos.y += jy;
      camera.position.copy(camPos);
      // The head stays closer to level than the bike does.
      camera.rotation.set(
        -0.19 + bike.pitch * 0.6,
        -v.heading - bike.steer * 0.35,
        -v.lean * 0.45,
        'YXZ',
      );
      fov = 74 + clamp(bike.speed, 0, 16) * 0.5;
      camera.near = 0.08;
    } else {
      const back = 4.7 + clamp(bike.speed, 0, 16) * 0.09;
      let tx = v.x - sin * back;
      let tz = v.z + cos * back;
      // Pull in when a wall is behind the rider.
      for (
        let k = 0.95;
        k > 0.25 && (index.inside(tx, tz, v.y + 2) || forest.hit(tx, tz, 0.5));
        k -= 0.12
      ) {
        tx = v.x - sin * back * k;
        tz = v.z + cos * back * k;
      }
      const floor = net.ground(tx, tz, v.y + 0.5, { y: 0, surface: 'road', road: -1 }).y;
      const ty = Math.max(v.y + 2.15, floor + 0.7);
      const k = camSnap ? 0 : 1;
      camPos.set(
        damp(camPos.x, tx, 7, k ? dt : 9),
        damp(camPos.y, ty, 5, k ? dt : 9),
        damp(camPos.z, tz, 7, k ? dt : 9),
      );
      const lx = v.x + sin * 5;
      const lz = v.z - cos * 5;
      camLook.set(
        damp(camLook.x, lx, 10, k ? dt : 9),
        damp(camLook.y, v.y + 1.35, 7, k ? dt : 9),
        damp(camLook.z, lz, 10, k ? dt : 9),
      );
      camera.position.set(camPos.x + jx, camPos.y + jy, camPos.z);
      camera.up.set(0, 1, 0);
      camera.lookAt(camLook);
      camera.rotateZ(-v.lean * 0.16);
      fov = 58 + clamp(bike.speed, 0, 16) * 0.75;
      camera.near = 0.25;
    }
    camera.fov = camSnap ? fov : damp(camera.fov, fov, 4, dt);
    camera.updateProjectionMatrix();
    camSnap = false;
  };

  const updateHud = () => {
    text('mph', String(Math.round(Math.abs(bike.speed) * 2.23694)));
    text('miles', (bike.distance / 1609.344).toFixed(2));
    $('stamina').style.transform = `scaleX(${bike.stamina.toFixed(3)})`;
    const bar = $('stamina').parentElement!;
    bar.classList.toggle('low', bike.stamina < 0.2);
    bar.setAttribute('aria-valuenow', String(Math.round(bike.stamina * 100)));
    text('hood', neighborhood(bike.x, bike.z));
    const r = bike.ground.road;
    if (r >= 0 && net.roads[r].name) text('street', net.roads[r].name);
    else if (r < 0 && bike.ground.surface === 'grass') text('street', '');
    const w = weather.read(U.uRain.value, clock);
    const hi = heatIndex(w.temp, w.rh);
    text('hi', String(Math.round(hi)));
    text('hi-level', heatLevel(hi));
    text(
      'hi-src',
      `${Math.round(w.temp)}°F, ${Math.round(w.rh)}% humidity${w.live ? ', live' : ', simulated'}`,
    );
    heat.dataset.level = heatLevel(hi);
    map.draw(bike.x, bike.z, bike.heading);
  };

  const hideInMirror = [...roadMeshes, water];
  const world = new THREE.Vector3();
  const simulate = (dt: number) => {
    clock += dt;
    if (sunk > 0) {
      sunk -= dt;
      if (sunk <= 0) recover();
    }
    const frozen = sunk > 0;
    const pedal = frozen ? 0 : held('KeyW', 'ArrowUp');
    bike.update(
      dt,
      {
        pedal,
        brake: held('KeyS', 'ArrowDown'),
        steer: held('KeyD', 'ArrowRight') - held('KeyA', 'ArrowLeft'),
        sprint: !!held('ShiftLeft', 'ShiftRight'),
      },
      U.uWet.value,
    );
    crowd.update(dt, bike, U.uRain.value);
    sound.update(
      bike.speed,
      !pedal,
      !bike.airborne,
      bike.ground.surface === 'grass' || bike.ground.surface === 'sidewalk',
      U.uRain.value,
      bike.wheel,
    );
  };
  const draw = (dt: number) => {
    rider.update(bike, first && mode === 'auto', dt);
    crowd.draw(camera);
    if (mode === 'auto') placeCamera(dt);
    camera.updateMatrixWorld();
    camera.getWorldPosition(world);
    forest.update(world.x, world.z);
    landmarks(clock, world.x, world.z);
    const haze = U.uRain.value > 0.6 ? 0.6 : 1;
    for (const c of culled)
      c.obj.visible = Math.hypot(c.x - world.x, c.z - world.z) < c.range * haze + 300;
    lamps.warm.color.setRGB(3.2, 2.3, 1.25).multiplyScalar(0.55 + 0.6 * U.uRain.value);
    air.update(
      dt,
      camera,
      new THREE.Vector3(bike.view.x, bike.view.y, bike.view.z).addScaledVector(
        new THREE.Vector3(Math.sin(bike.view.heading), 0, -Math.cos(bike.view.heading)),
        45,
      ),
    );
    renderer.info.reset();
    const wet = U.uWet.value > 0.05;
    const nearRiver = hf.riverDist(world.x, world.z) < 49;
    if (wet && bike.view.y > -0.6)
      air.reflect(
        camera,
        clamp(
          net.ground(world.x, world.z, bike.view.y + 0.5, { y: 0, surface: 'road', road: -1 }).y,
          0,
          20,
        ),
        hideInMirror,
      );
    else if (nearRiver && world.y > WATER_Y + 0.3)
      air.reflect(camera, WATER_Y, hideInMirror.slice(-1));
    else U.uReflOn.value = 0;
    renderer.render(scene, camera);
  };

  let last = performance.now();
  const frame = (now: number) => {
    const raw = (now - last) / 1000;
    last = now;
    const dt = clamp(raw, 0.0005, 0.1);
    simulate(dt);
    draw(dt);
    if (now - hudAt > 50) {
      hudAt = now;
      updateHud();
    }
    // Ignore pauses such as a background tab.
    if (raw < 0.5 && !fixed) {
      avg += (raw - avg) * 0.05;
      slow = avg > 1 / 50 ? slow + raw : 0;
      quick = avg < 1 / 58.5 ? quick + raw : 0;
      if (slow > 1.2 && scale > 0.6) {
        scale = Math.max(0.6, scale * 0.85);
        air.reflectionScale = 0.35;
        slow = 0;
        avg = 1 / 60;
        resize();
      } else if (quick > 12 && scale < Math.min(devicePixelRatio, 2) * 0.99) {
        scale = Math.min(devicePixelRatio, 2, scale * 1.1);
        quick = 0;
        resize();
      }
    }
  };

  await step('Compiling shaders', 0.97);
  draw(0.016);
  updateHud();
  $('hud').hidden = false;
  $('load').classList.add('done');
  setTimeout(() => $('load').remove(), 900);
  if (!params.has('help')) setTimeout(() => help.classList.add('off'), 16000);

  if (params.has('debug')) {
    // Deterministic hooks for scripts/verify.mjs.
    Object.assign(window, {
      sim: {
        bike,
        net,
        hf,
        index,
        air,
        U,
        renderer,
        camera,
        scene,
        forest,
        rider,
        crowd,
        teleport,
        updateHud,
        counts: {
          buildings: built.total,
          houses: built.instanced,
          trees: forest.trees.length,
          lamps: lamps.count,
          signals,
        },
        advance(seconds: number) {
          for (let t = 0; t < seconds; t += 1 / 60) simulate(1 / 60);
        },
        render(dt = 0.016) {
          draw(dt);
          updateHud();
        },
        /** Free camera for inspection; call with no arguments to return to the rider. */
        look(p?: number[], t?: number[], fov = 60) {
          mode = p ? 'free' : 'auto';
          if (!p || !t) return void (camSnap = true);
          camera.position.set(p[0], p[1], p[2]);
          camera.up.set(0, 1, 0);
          camera.lookAt(t[0], t[1], t[2]);
          camera.near = 0.3;
          camera.fov = fov;
          camera.updateProjectionMatrix();
        },
        first(v: boolean) {
          first = v;
          camSnap = true;
        },
      },
    });
  }
  if (!params.has('paused')) {
    last = performance.now();
    renderer.setAnimationLoop(frame);
  }
}

start().catch((err: unknown) => {
  console.error(err);
  $('step').textContent = err instanceof Error ? err.message : 'Could not start the simulator';
});
