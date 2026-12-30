/** Walkers, joggers and other cyclists around the player, following the real trails and pavements. */
import * as THREE from 'three';
import type { Bike } from './bike';
import type { BuildingIndex } from './buildings';
import { Network, hasKerb, type NetRoad } from './network';
import { Character, type Cast, type Clip, type Palette } from './people';
import { Rider, type Ridden } from './rider';
import { clamp, damp, rng } from './util';

const NEAR = 28;
const FAR = 165;
const DROP = 200;
/** Metres per clip loop, from characters.py; keeps feet planted at any speed. */
const STRIDE = { Walk: 1.28, Jog: 2.05 };
const WALK_CLIPS: Clip[] = ['Walk', 'Jog', 'Stand', 'Wave'];

const SKIN = [0x5b3a28, 0x7a4e35, 0x9a6a4a, 0xb98562, 0xd7a585, 0x4a2e20];
const TOPS = [0xc7502e, 0x2f5d7c, 0xe8e2d2, 0x3d6b4f, 0xd9a441, 0x6b7f8c, 0x20262c, 0xa84a5b];
const BOTTOMS = [0x20262c, 0x39434d, 0x5c5a4c, 0x1f2f45, 0x6f6558];
const HAIR = [0x17110e, 0x2b1c14, 0x4b3322, 0x8a6a42, 0x6d6a66];
const SHOES = [0xe4e2da, 0x2a2d31, 0xc7502e, 0x8fa3ad];
const FRAMES = [0x2f5d7c, 0x1d1f22, 0xd9a441, 0x3d6b4f];

const WALKABLE = (r: NetRoad) =>
  !r.bridge &&
  (r.c === 'cycleway' ||
    r.c === 'path' ||
    r.c === 'pedestrian' ||
    (hasKerb(r.c) && r.c !== 'trunk'));
const RIDEABLE = (r: NetRoad) => r.c === 'cycleway';

type Route = { road: number; i: number; dir: 1 | -1 };

class Agent {
  x = 0;
  y = 0;
  z = 0;
  heading = 0;
  speed = 0;
  active = false;
  /** Just spawned: pose before the first draw. */
  fresh = false;
  phase = Math.random();
  /** Sideways shift to make room, and how long to keep it. */
  dodge = 0;
  dodgeFor = 0;
  pause = 0;
  wave = 0;
  waved = false;
  stand = 0;
  jog = 0;
  route: Route = { road: 0, i: 0, dir: 1 };
  side: 1 | -1 = 1;
  cruise = 1.3;
  loiter = false;
  readonly model: { root: THREE.Object3D };
  readonly body: Character | null = null;
  readonly rider: Rider | null = null;
  readonly ride: Ridden | null = null;
  readonly size: number;

  constructor(cast: Cast, cyclist: boolean, r: () => number, n: number) {
    const pick = <T>(a: T[]) => a[Math.floor(r() * a.length)];
    const pal: Palette = {
      skin: pick(SKIN),
      top: TOPS[n % TOPS.length],
      bottom: pick(BOTTOMS),
      shoe: pick(SHOES),
      sole: 0xd8d6ce,
      hair: pick(HAIR),
      dark: 0x15171a,
      accent: pick(TOPS),
    };
    this.size = 0.94 + r() * 0.1;
    if (cyclist) {
      this.size = 1;
      this.rider = new Rider(cast, pal, FRAMES[n % FRAMES.length]);
      this.rider.simplify();
      this.ride = {
        view: { x: 0, y: 0, z: 0, heading: 0, lean: 0 },
        pitch: 0,
        jolt: 0,
        steer: 0,
        wheel: 0,
        crank: r() * 6,
        speed: 0,
        distance: 0,
        sprinting: false,
        braking: false,
        airborne: false,
        resting: false,
      };
      this.model = this.rider;
    } else {
      this.body = new Character(cast, n % 2 ? 'WalkerB' : 'WalkerA', pal, WALK_CLIPS);
      this.body.root.scale.setScalar(this.size * (n % 2 ? 0.95 : 1));
      this.model = this.body;
    }
    this.model.root.visible = false;
  }
}

export class Crowd {
  readonly agents: Agent[] = [];
  /** Turned off by tests that need an empty trail. */
  enabled = true;
  private readonly at = new Map<number, number[]>();
  private readonly r = rng(713);
  private readonly probe = { y: 0, surface: 'road' as const, road: -1 } as Parameters<
    Network['ground']
  >[3];
  private fill = true;
  private tick = 0;
  private since = 0;

  constructor(
    cast: Cast,
    private readonly net: Network,
    private readonly index: BuildingIndex,
    scene: THREE.Scene,
    walkers = 14,
    cyclists = 4,
  ) {
    for (let i = 0; i < walkers + cyclists; i++) {
      const a = new Agent(cast, i >= walkers, this.r, i);
      this.agents.push(a);
      scene.add(a.model.root);
    }
    net.roads.forEach((road, ri) => {
      if (!WALKABLE(road) && !(RIDEABLE(road) || (road.foot && road.c !== 'crosswalk'))) return;
      for (const n of road.nodes) {
        const l = this.at.get(n);
        if (l) l.push(ri);
        else this.at.set(n, [ri]);
      }
    });
  }

  /** Repopulate straight away, even in plain view: used after a teleport. */
  reset() {
    for (const a of this.agents) this.stop(a);
    this.fill = true;
  }

  /** Bell: whoever is ahead and close steps aside. Returns how many heard it. */
  bell(bike: Bike): number {
    let n = 0;
    for (const a of this.agents) {
      if (!a.active) continue;
      const dx = a.x - bike.x;
      const dz = a.z - bike.z;
      const d = Math.hypot(dx, dz);
      const ahead = (dx * Math.sin(bike.heading) - dz * Math.cos(bike.heading)) / (d || 1);
      if (d > 32 || ahead < 0.4) continue;
      a.dodgeFor = 4;
      n++;
    }
    return n;
  }

  private stop(a: Agent) {
    a.active = false;
    a.model.root.visible = false;
  }

  private width(road: NetRoad, cyclist: boolean) {
    // Pavements start past the kerb; on trails keep to the right-hand edge.
    if (!road.foot) return road.w / 2 + 1.15;
    return cyclist ? road.w * 0.2 : Math.max(0.35, road.w / 2 - 0.45);
  }

  private target(a: Agent, out: { x: number; z: number; h: number }) {
    const { net } = this;
    const road = net.roads[a.route.road];
    const n = road.nodes;
    const p = n[a.route.i];
    const q = n[a.route.i + a.route.dir];
    const dx = net.x[q] - net.x[p];
    const dz = net.z[q] - net.z[p];
    const l = Math.hypot(dx, dz) || 1;
    // Right of travel on trails; walkers on a pavement keep to their own side of the street.
    const off = this.width(road, !!a.rider) + a.dodge * (road.foot ? 1.1 : 0.35);
    const s = road.foot ? 1 : a.side;
    const t = clamp(((a.x - net.x[p]) * dx + (a.z - net.z[p]) * dz) / (l * l), 0, 1.2);
    const ahead = Math.min(t * l + (a.rider ? 3.5 : 1.6), l + 0.6);
    out.x = net.x[p] + (dx / l) * ahead - (dz / l) * off * s;
    out.z = net.z[p] + (dz / l) * ahead + (dx / l) * off * s;
    out.h = Math.atan2(dx, -dz);
    return t * l > l - 0.5;
  }

  private next(a: Agent): boolean {
    const { net } = this;
    const r = a.route;
    const road = net.roads[r.road];
    const node = road.nodes[r.i + r.dir];
    const on = r.i + 2 * r.dir;
    if (on >= 0 && on < road.nodes.length) {
      r.i += r.dir;
      return true;
    }
    const h = Math.atan2(
      net.x[node] - net.x[road.nodes[r.i]],
      -(net.z[node] - net.z[road.nodes[r.i]]),
    );
    const ways: Route[] = [];
    for (const ri of this.at.get(node) ?? []) {
      const o = net.roads[ri];
      // Stay on the same kind of route so nobody walks out of a park into traffic lanes.
      if (o.foot !== road.foot || (a.rider && !RIDEABLE(o))) continue;
      const k = o.nodes.indexOf(node);
      for (const dir of [1, -1] as const) {
        const m = o.nodes[k + dir];
        if (m === undefined || (ri === r.road && k + dir === r.i)) continue;
        const c = Math.cos(Math.atan2(net.x[m] - net.x[node], -(net.z[m] - net.z[node])) - h);
        if (c < 0.1) continue;
        ways.push({ road: ri, i: k, dir });
      }
    }
    if (!ways.length) {
      r.dir = -r.dir as 1 | -1;
      r.i = r.dir === 1 ? 0 : road.nodes.length - 1;
      return !a.rider;
    }
    a.route = ways[Math.floor(this.r() * ways.length)];
    return true;
  }

  private spawn(a: Agent, bike: Bike): boolean {
    const { net, r } = this;
    const ang = r() * Math.PI * 2;
    const near = this.fill ? 14 : NEAR;
    const d = near + Math.sqrt(r()) * (FAR - near) * (this.fill ? 0.75 : 1);
    const px = bike.x + Math.sin(ang) * d;
    const pz = bike.z - Math.cos(ang) * d;
    // Nobody pops into view close ahead.
    if (!this.fill && d < 110 && Math.cos(ang - bike.heading) > 0.35) return false;
    const ok = a.rider ? RIDEABLE : WALKABLE;
    for (const si of net.stripsAt(px, pz)) {
      const s = net.strips[si];
      if (s.road < 0 || s.surface === 'sidewalk') continue;
      const road = net.roads[s.road];
      if (!ok(road) || (road.foot && Math.abs(s.ay - s.by) > 1.2)) continue;
      if (a.rider && road.nodes.length < 4) continue;
      let i = 0;
      let bd = Infinity;
      for (let k = 0; k < road.nodes.length - 1; k++) {
        const e = Math.hypot(net.x[road.nodes[k]] - px, net.z[road.nodes[k]] - pz);
        if (e < bd) {
          bd = e;
          i = k;
        }
      }
      if (Math.hypot(net.x[road.nodes[i]] - px, net.z[road.nodes[i]] - pz) > 40) continue;
      const dir = r() < 0.5 ? 1 : -1;
      a.route = { road: s.road, i: dir === 1 ? i : i + 1, dir };
      a.side = r() < 0.5 ? 1 : -1;
      a.dodge = a.dodgeFor = a.pause = a.wave = 0;
      a.waved = false;
      const from = road.nodes[a.route.i];
      const to = road.nodes[a.route.i + dir];
      const t = r() * 0.8;
      a.x = net.x[from] + (net.x[to] - net.x[from]) * t;
      a.z = net.z[from] + (net.z[to] - net.z[from]) * t;
      const goal = { x: 0, z: 0, h: 0 };
      this.target(a, goal);
      a.x = goal.x;
      a.z = goal.z;
      a.heading = goal.h;
      a.y = net.y[from] + (net.y[to] - net.y[from]) * t;
      this.probe.road = s.road;
      const g = net.ground(a.x, a.z, a.y + 0.05, this.probe);
      if (g.surface === 'water' || this.index.near(a.x, a.z, 0.4)) return false;
      if (Math.abs(g.y - a.y) > 0.7 || Math.hypot(a.x - bike.x, a.z - bike.z) < near * 0.8)
        return false;
      if (this.agents.some((o) => o !== a && o.active && Math.hypot(o.x - a.x, o.z - a.z) < 5))
        return false;
      a.y = g.y;
      const jog = !a.rider && road.foot && r() < 0.45;
      a.loiter = !a.rider && !jog && r() < 0.18;
      a.cruise = a.rider ? 4.4 + r() * 2.2 : jog ? 2.5 + r() * 0.8 : 1.15 + r() * 0.4;
      a.speed = a.loiter ? 0 : a.cruise;
      a.stand = a.loiter ? 1 : 0;
      a.jog = jog ? 1 : 0;
      if (a.loiter) a.heading += (r() - 0.5) * 2.4;
      a.active = a.fresh = true;
      a.model.root.visible = true;
      return true;
    }
    return false;
  }

  update(dt: number, bike: Bike, rain: number) {
    const { net, probe } = this;
    this.since += dt;
    bike.others.length = 0;
    if (!this.enabled) {
      for (const a of this.agents) if (a.active) this.stop(a);
      return;
    }
    // Rain clears most people off the trails.
    const want = Math.round(this.agents.length * (rain > 0.4 ? 0.35 : 1));
    let live = 0;
    for (const a of this.agents) if (a.active) live++;
    const goal = { x: 0, z: 0, h: 0 };
    for (const a of this.agents) {
      if (!a.active) {
        if (live < want)
          for (let k = 0; k < (this.fill ? 60 : 2); k++)
            if (this.spawn(a, bike)) {
              live++;
              break;
            }
        if (!a.active) continue;
      }
      const dx = a.x - bike.x;
      const dz = a.z - bike.z;
      const dist = Math.hypot(dx, dz);
      const front = (dx * Math.sin(bike.heading) - dz * Math.cos(bike.heading)) / (dist || 1);
      if (dist > DROP || (live > want && dist > 60 && front < 0.2)) {
        this.stop(a);
        live--;
        continue;
      }

      // Make room for a bike coming up fast, and greet one passing slowly.
      if (dist < 6 && front > 0.5 && bike.speed > 2) a.dodgeFor = Math.max(a.dodgeFor, 1.5);
      if (
        !a.rider &&
        !a.waved &&
        dist < 9 &&
        dist > 2.5 &&
        bike.speed < 4.5 &&
        (a.loiter || a.pause > 0)
      ) {
        a.waved = true;
        a.wave = 1;
      }
      a.dodgeFor = Math.max(0, a.dodgeFor - dt);
      a.dodge = damp(a.dodge, a.dodgeFor > 0 ? 1 : 0, 3, dt);
      a.pause = Math.max(0, a.pause - dt);
      a.wave = Math.max(0, a.wave - dt / 2);

      let cruise = a.loiter || a.pause > 0 ? 0 : a.cruise;
      // Queue behind whoever is just ahead, the player included.
      const sin = Math.sin(a.heading);
      const cos = Math.cos(a.heading);
      const block = (x: number, z: number, y: number, v: number, gap: number) => {
        const ox = x - a.x;
        const oz = z - a.z;
        const along = ox * sin - oz * cos;
        if (
          along > 0 &&
          along < gap &&
          Math.abs(ox * cos + oz * sin) < 0.75 &&
          Math.abs(y - a.y) < 1.5
        )
          cruise = Math.min(cruise, Math.max(0, v) * clamp((along - 1.2) / (gap - 1.2), 0, 1));
      };
      const gap = a.rider ? 7 : 2.4;
      block(bike.x, bike.z, bike.y, bike.speed * Math.cos(bike.heading - a.heading), gap);
      for (const o of this.agents)
        if (o !== a && o.active)
          block(o.x, o.z, o.y, o.speed * Math.cos(o.heading - a.heading), gap);
      a.speed = damp(a.speed, cruise, a.rider ? 1.6 : 4, dt);

      const was = a.heading;
      if (!a.loiter) {
        for (let k = 0; k < 3 && this.target(a, goal); k++)
          if (!this.next(a)) {
            this.stop(a);
            break;
          }
        if (!a.active) {
          live--;
          continue;
        }
        const aim = Math.atan2(goal.x - a.x, -(goal.z - a.z));
        const turn = Math.atan2(Math.sin(aim - a.heading), Math.cos(aim - a.heading));
        if (a.speed > 0.05) a.heading += turn * (1 - Math.exp(-(a.rider ? 3.2 : 5) * dt));
        a.x += Math.sin(a.heading) * a.speed * dt;
        a.z -= Math.cos(a.heading) * a.speed * dt;
      }
      probe.road = a.route.road;
      net.ground(a.x, a.z, a.y, probe);
      // Wandered into the bayou or off a drop: quietly retire once out of sight.
      if (probe.surface === 'water' || Math.abs(probe.y - a.y) > 1.6) {
        this.stop(a);
        live--;
        continue;
      }
      const y0 = a.y;
      a.y = damp(a.y, probe.y, 12, dt);
      bike.others.push({
        x: a.x,
        y: a.y,
        z: a.z,
        r: a.rider ? 0.45 : 0.28,
        hit: (v) => {
          a.dodgeFor = 3;
          if (v > 2) a.pause = 2.2;
        },
      });
      this.move(a, dt, was, y0);
    }
    this.fill = false;
  }

  /** Advance the animation state; cheap, and independent of drawing. */
  private move(a: Agent, dt: number, was: number, y0: number) {
    if (a.ride) {
      const r = a.ride;
      const v = r.view;
      const yaw = (a.heading - was) / Math.max(dt, 1e-3);
      v.x = a.x;
      v.y = a.y;
      v.z = a.z;
      v.heading = a.heading;
      v.lean = damp(v.lean, clamp((a.speed * yaw) / 9.81, -0.5, 0.5), 6, dt);
      r.steer = damp(r.steer, clamp(yaw / Math.max(a.speed, 1), -0.4, 0.4), 8, dt);
      r.pitch = damp(r.pitch, Math.atan2(a.y - y0, Math.max(a.speed * dt, 0.02)) * 0.7, 6, dt);
      r.resting = a.speed < 0.3;
      r.speed = a.speed;
      r.wheel += (a.speed * dt) / 0.345;
      if (!r.resting) r.crank += dt * (2 + a.speed * 1.05);
      return;
    }
    const b = a.body!;
    a.stand = damp(a.stand, a.speed < 0.25 ? 1 : 0, 6, dt);
    a.jog = damp(a.jog, a.speed > 2 ? 1 : 0, 3, dt);
    const stride = (STRIDE.Walk + (STRIDE.Jog - STRIDE.Walk) * a.jog) * b.root.scale.x;
    a.phase += a.stand > 0.5 ? dt / b.duration('Stand') : (a.speed * dt) / stride;
  }

  /** Pose the visible figures. Distant ones update every other frame. */
  draw(camera: THREE.Camera) {
    this.tick++;
    const dt = Math.min(this.since, 0.1);
    this.since = 0;
    this.agents.forEach((a, i) => {
      const { root } = a.model;
      if (!a.active) return;
      const far = Math.hypot(a.x - camera.position.x, a.z - camera.position.z);
      root.visible = far < 190;
      if (!root.visible) return;
      const skip = far > 60 && !a.fresh && (this.tick + i) % 2;
      a.fresh = false;
      if (a.ride && a.rider) {
        if (skip) a.rider.root.position.set(a.x, a.y, a.z);
        else a.rider.update(a.ride, false, far > 60 ? dt * 2 : dt);
        return;
      }
      root.position.set(a.x, a.y, a.z);
      root.rotation.y = -a.heading;
      if (skip) return;
      const b = a.body!;
      const wave = a.stand * clamp(Math.min(a.wave, 1 - a.wave) * 8, 0, 1);
      b.set('Wave', wave, Math.min(1 - a.wave, 0.999));
      b.set('Stand', a.stand - wave, a.phase);
      b.set('Jog', (1 - a.stand) * a.jog, a.phase);
      b.set('Walk', (1 - a.stand) * (1 - a.jog), a.phase);
      b.apply();
    });
  }
}
