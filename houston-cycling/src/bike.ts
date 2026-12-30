/** Arcade-realistic bicycle dynamics on a fixed step. Headings: 0 = north, clockwise positive. */
import type { BuildingIndex } from './buildings';
import type { Bounds } from './data';
import type { Forest } from './scatter';
import type { Ground, Network } from './network';
import { clamp, damp } from './util';

export type Controls = { pedal: number; brake: number; steer: number; sprint: boolean };
export type BikeEvent = 'curb' | 'crash' | 'splash' | 'land' | 'hop';

const G = 9.81;
const MASS = 88;
const WHEELBASE = 1.02;
const POWER = 330; // W at the wheel, a fit rider pushing on
const SPRINT_POWER = 980;
const MAX_FORCE = 230;
const CDA = 0.46;
const AIR = 1.17;
const STEP = 1 / 120;
const RADIUS = 0.42;

const ROLL: Record<Ground['surface'], number> = {
  road: 0.006,
  trail: 0.006,
  sidewalk: 0.008,
  grass: 0.034,
  water: 0.5,
};

export class Bike {
  x = 0;
  y = 0;
  z = 0;
  heading = 0;
  speed = 0;
  vy = 0;
  lean = 0;
  steer = 0;
  pitch = 0;
  /** Suspension-like visual offset from kerb strikes and landings. */
  jolt = 0;
  private joltV = 0;
  airborne = false;
  stamina = 1;
  sprinting = false;
  braking = false;
  resting = true;
  private winded = false;
  crank = 0;
  wheel = 0;
  distance = 0;
  /** People in the way, refreshed by the crowd each frame. */
  others: { x: number; y: number; z: number; r: number; hit: (speed: number) => void }[] = [];
  readonly ground: Ground = { y: 0, surface: 'road', road: -1 };
  private readonly probe: Ground = { y: 0, surface: 'road', road: -1 };
  private acc = 0;
  private crashHold = 0;
  private prev = { x: 0, y: 0, z: 0, heading: 0, lean: 0 };
  /** Interpolated pose for rendering. */
  readonly view = { x: 0, y: 0, z: 0, heading: 0, lean: 0 };

  constructor(
    private readonly net: Network,
    private readonly buildings: BuildingIndex,
    private readonly forest: Forest,
    private readonly bounds: Bounds,
    private readonly emit: (e: BikeEvent, strength: number) => void,
  ) {}

  place(x: number, y: number, z: number, heading: number) {
    this.x = x;
    this.z = z;
    this.ground.road = -1;
    this.net.ground(x, z, y + 0.3, this.ground);
    this.y = this.ground.y;
    this.heading = heading;
    this.speed =
      this.vy =
      this.lean =
      this.steer =
      this.pitch =
      this.jolt =
      this.joltV =
      this.acc =
      this.crashHold =
        0;
    this.airborne = false;
    this.save();
    Object.assign(this.view, this.prev);
  }
  private save() {
    const p = this.prev;
    p.x = this.x;
    p.y = this.y;
    p.z = this.z;
    p.heading = this.heading;
    p.lean = this.lean;
  }

  hop() {
    if (this.airborne || this.speed < 0.8) return;
    this.vy = 2.75;
    this.airborne = true;
    this.emit('hop', 1);
  }

  update(dt: number, c: Controls, wet: number) {
    this.acc = Math.min(this.acc + dt, 0.12);
    while (this.acc >= STEP) {
      this.save();
      this.step(STEP, c, wet);
      this.acc -= STEP;
    }
    const t = this.acc / STEP;
    const { prev: p, view: v } = this;
    v.x = p.x + (this.x - p.x) * t;
    v.y = p.y + (this.y - p.y) * t;
    v.z = p.z + (this.z - p.z) * t;
    v.heading = p.heading + (this.heading - p.heading) * t;
    v.lean = p.lean + (this.lean - p.lean) * t;
  }

  private step(dt: number, c: Controls, wet: number) {
    const sin = Math.sin(this.heading);
    const cos = Math.cos(this.heading);
    this.crashHold = Math.max(0, this.crashHold - dt);

    // Stamina: about 7 s of sprint, 14 s to recover; an empty tank must refill a little first.
    if (this.stamina <= 0) this.winded = true;
    if (this.stamina > 0.18) this.winded = false;
    this.sprinting = c.sprint && c.pedal > 0 && !this.winded && this.speed > 0.5;
    this.stamina = clamp(
      this.stamina + dt * (this.sprinting ? -1 / 7 : c.pedal > 0 ? 1 / 17 : 1 / 11),
      0,
      1,
    );

    // Longitudinal forces.
    const v = this.speed;
    let f = 0;
    if (c.pedal > 0 && !this.airborne && this.crashHold === 0)
      f +=
        c.pedal *
        Math.min(
          (this.sprinting ? SPRINT_POWER : POWER) / Math.max(v, 0.6),
          this.sprinting ? MAX_FORCE * 1.5 : MAX_FORCE,
        );
    f -= 0.5 * AIR * CDA * v * Math.abs(v);
    if (!this.airborne) {
      f -=
        Math.sign(v) *
        MASS *
        G *
        ROLL[this.ground.surface] *
        (1 + wet * 0.2) *
        Math.min(1, Math.abs(v) * 2);
      f -= MASS * G * Math.sin(this.pitch);
      if (c.brake > 0) {
        if (v > 0.15) f -= c.brake * MASS * (wet > 0.3 ? 3.9 : 6.2);
        else if (c.pedal === 0) f -= v > -1.3 ? MASS * 1.6 : 0; // paddle backwards
      } else if (v < 0) f += MASS * 3 * Math.min(1, -v * 2);
    }
    this.speed += (f / MASS) * dt;
    if (
      c.pedal === 0 &&
      c.brake === 0 &&
      Math.abs(this.speed) < 0.12 &&
      Math.abs(this.pitch) < 0.03
    )
      this.speed = 0;

    // Steering: the tyre-grip lean limit sets the tightest line at speed.
    const maxLean = (wet > 0.3 ? 0.44 : 0.62) * (this.ground.surface === 'grass' ? 0.75 : 1);
    const va = Math.max(Math.abs(this.speed), 0.5);
    const maxSteer = Math.min(0.62, Math.atan((G * Math.tan(maxLean) * WHEELBASE) / (va * va)));
    this.steer = damp(this.steer, c.steer * maxSteer, this.airborne ? 2 : 5.5 + 5 / (1 + va), dt);
    const yaw = this.airborne ? 0 : (this.speed * Math.tan(this.steer)) / WHEELBASE;
    this.heading += yaw * dt;
    const wantLean = clamp(Math.atan((this.speed * yaw) / G), -0.7, 0.7);
    this.lean = damp(this.lean, this.airborne ? this.lean * 0.6 : wantLean, 9, dt);

    // Move, then resolve solid obstacles.
    const flat = this.airborne ? 1 : Math.cos(this.pitch);
    let nx = this.x + sin * this.speed * flat * dt;
    let nz = this.z - cos * this.speed * flat * dt;
    [nx, nz] = this.collide(nx, nz, sin, cos);
    const b = this.bounds;
    nx = clamp(nx, b.x0 + 15, b.x1 - 15);
    nz = clamp(nz, b.z0 + 15, b.z1 - 15);
    const moved = Math.hypot(nx - this.x, nz - this.z);
    this.distance += moved;
    this.x = nx;
    this.z = nz;
    this.wheel += (this.speed * dt) / 0.345;
    this.braking = c.brake > 0;
    this.resting = c.pedal === 0 && !this.airborne && Math.abs(this.speed) < 0.3;
    if (c.pedal > 0) this.crank += dt * clamp(3 + this.speed * 0.75, 3, this.sprinting ? 12 : 9.4);
    else {
      // Coast with the pedals level; at a stop, bring the right pedal up ready to push off.
      const step = this.resting ? Math.PI * 2 : Math.PI;
      const rest = this.resting ? -0.55 : 0;
      const goal = Math.ceil((this.crank - rest) / step - 0.02) * step + rest;
      this.crank += Math.min(Math.max(goal - this.crank, 0), dt * (this.resting ? 5 : 3.2));
    }

    // Vertical.
    this.net.ground(this.x, this.z, this.y, this.ground);
    const g = this.ground.y;
    if (this.airborne) {
      this.vy -= G * dt;
      this.y += this.vy * dt;
      if (this.y <= g) {
        this.emit('land', clamp(-this.vy / 5, 0.1, 1));
        this.joltV -= clamp(-this.vy * 0.55, 0, 3);
        this.y = g;
        this.vy = 0;
        this.airborne = false;
      }
    } else {
      const rise = g - this.y;
      if (rise > 0.07) {
        // Rode square into a kerb: lose speed unless rolling slowly.
        const hit = clamp((Math.abs(this.speed) - 1.8) / 6, 0, 1);
        this.speed *= 1 - 0.42 * hit;
        this.joltV += 1 + 2.2 * hit;
        this.emit('curb', 0.25 + hit * 0.75);
        this.y = g;
      } else if (rise < -0.09) {
        this.airborne = true;
        this.vy = 0;
      } else this.y = g;
    }

    // Pitch from the ground under each wheel.
    const reach = 0.55;
    this.probe.road = this.ground.road;
    const ahead = this.net.ground(this.x + sin * reach, this.z - cos * reach, this.y, this.probe).y;
    this.probe.road = this.ground.road;
    const behind = this.net.ground(
      this.x - sin * reach,
      this.z + cos * reach,
      this.y,
      this.probe,
    ).y;
    const slope = this.airborne
      ? clamp(this.vy * 0.06, -0.2, 0.2)
      : clamp(Math.atan2(ahead - behind, reach * 2), -0.45, 0.45);
    this.pitch = damp(this.pitch, slope, this.airborne ? 6 : 14, dt);

    this.joltV += (-this.jolt * 420 - this.joltV * 24) * dt;
    this.jolt = clamp(this.jolt + this.joltV * dt, -0.12, 0.12);

    if (this.ground.surface === 'water' && this.y < -1) this.emit('splash', 1);
  }

  private collide(x: number, z: number, sin: number, cos: number): [number, number] {
    const y = this.y + 0.5;
    const push = (px: number, pz: number, dist: number) => {
      const l = Math.hypot(px, pz) || 1;
      const n = [px / l, pz / l];
      x += n[0] * dist;
      z += n[1] * dist;
      const into = -(sin * n[0] - cos * n[1]) * Math.sign(this.speed || 1);
      if (into <= 0.02) return;
      const impact = Math.abs(this.speed) * into;
      if (impact > 3.2) {
        this.emit('crash', clamp(impact / 12, 0.2, 1));
        this.crashHold = 0.5;
        this.speed *= -0.16;
        this.joltV += 1.6;
      } else {
        this.speed *= 1 - into * 0.25;
        // Glance along the wall.
        const along = Math.sign(sin * -n[1] - cos * n[0]) || 1;
        this.heading += along * into * 0.04;
      }
    };
    for (const i of this.net.wallsAt(x, z)) {
      const w = this.net.walls[i];
      if (y < w.y0 || y > w.y1 + 0.4) continue;
      const dx = w.bx - w.ax;
      const dz = w.bz - w.az;
      const t = clamp(((x - w.ax) * dx + (z - w.az) * dz) / (dx * dx + dz * dz || 1e-9), 0, 1);
      const ox = x - w.ax - dx * t;
      const oz = z - w.az - dz * t;
      const d = Math.hypot(ox, oz);
      if (d < RADIUS && d > 1e-5) push(ox, oz, RADIUS - d);
    }
    for (const i of this.buildings.at(x, z)) {
      const b = this.buildings.list[i];
      if (y < b.y0 || y > b.y1) continue;
      let best = Infinity;
      let bx = 0;
      let bz = 0;
      let inside = false;
      const r = b.ring;
      for (let p = 0, q = r.length - 1; p < r.length; q = p++) {
        const [ax, az] = r[q];
        const dx = r[p][0] - ax;
        const dz = r[p][1] - az;
        if (r[p][1] > z !== az > z && x < (dx * (z - az)) / dz + ax) inside = !inside;
        const t = clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1e-9), 0, 1);
        const ox = x - ax - dx * t;
        const oz = z - az - dz * t;
        const d = Math.hypot(ox, oz);
        if (d < best) {
          best = d;
          bx = ox;
          bz = oz;
        }
      }
      if (inside) push(-bx, -bz, best + RADIUS);
      else if (best < RADIUS && best > 1e-5) push(bx, bz, RADIUS - best);
    }
    for (const o of this.others) {
      const ox = x - o.x;
      const oz = z - o.z;
      const d = Math.hypot(ox, oz);
      if (d > o.r + RADIUS || Math.abs(o.y - this.y) > 1.5) continue;
      o.hit(Math.abs(this.speed));
      push(ox || 0.01, oz, o.r + RADIUS - d);
    }
    const t = this.forest.hit(x, z, RADIUS * 0.8);
    if (t && Math.abs(t.y - this.y) < 2) {
      const ox = x - t.x;
      const oz = z - t.z;
      push(ox || 0.01, oz, RADIUS * 0.8 + t.s * 0.045 - Math.hypot(ox, oz));
    }
    return [x, z];
  }
}
