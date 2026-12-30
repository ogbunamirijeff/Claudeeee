/** Bicycle, and the Blender-animated rider locked to its bars and pedals. Forward is -z, wheels touch y = 0. */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { plain } from './materials';
import { Character, type Cast, type Clip, type Palette } from './people';
import { damp } from './util';

/** What the model needs to know about the bike it shows. */
export type Ridden = {
  view: { x: number; y: number; z: number; heading: number; lean: number };
  pitch: number;
  jolt: number;
  steer: number;
  wheel: number;
  crank: number;
  speed: number;
  distance: number;
  sprinting: boolean;
  braking: boolean;
  airborne: boolean;
  /** Stopped with a foot on the ground. */
  resting: boolean;
};

export const RIDER_CLIPS: Clip[] = ['Pedal', 'Sprint', 'Brake', 'Hop', 'Idle'];
export const PLAYER: Palette = {
  skin: 0x9a6a4a,
  top: 0xe9e2d0,
  bottom: 0x20262c,
  shoe: 0xe4e2da,
  sole: 0x24272b,
  hair: 0x1d1512,
  dark: 0x15171a,
  accent: 0xb8431f,
};
/** Same tilt as IDLE_LEAN in blender/characters.py. */
const IDLE_LEAN = THREE.MathUtils.degToRad(11);

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const UP = V(0, 1, 0);

function tube(a: THREE.Vector3, b: THREE.Vector3, r: number, r2 = r, seg = 10) {
  const g = new THREE.CylinderGeometry(r2, r, a.distanceTo(b), seg);
  g.translate(0, a.distanceTo(b) / 2, 0);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, b.clone().sub(a).normalize()));
  g.translate(a.x, a.y, a.z);
  return g;
}

const WHEEL_R = 0.345;
const BB = V(0, 0.29, 0.06);
const HEAD = V(0, 0.86, -0.42);
/** Wrist position when the hand holds the grip, relative to the steering axis; matches the clips. */
const WRIST = V(0.277, 1.042, -0.396).sub(HEAD);
/** Ball of the foot, as modelled, relative to the ankle. */
const BALL = V(0.005, -0.085, -0.117);

function wheel(): THREE.Group {
  const g = new THREE.Group();
  const tyre = new THREE.Mesh(
    new THREE.TorusGeometry(WHEEL_R - 0.018, 0.019, 10, 48),
    plain({ color: 0x141414, roughness: 0.9 }),
  );
  const rim = new THREE.Mesh(
    new THREE.TorusGeometry(WHEEL_R - 0.045, 0.011, 6, 48),
    plain({ color: 0xb9bcc0, roughness: 0.3, metalness: 0.8 }),
  );
  const spokes: THREE.BufferGeometry[] = [tube(V(0, 0, -0.05), V(0, 0, 0.05), 0.022)];
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    const b = a + (i % 2 ? 0.35 : -0.35);
    spokes.push(
      tube(
        V(Math.cos(b) * 0.022, Math.sin(b) * 0.022, i % 4 < 2 ? 0.028 : -0.028),
        V(Math.cos(a) * 0.3, Math.sin(a) * 0.3, 0),
        0.0016,
        0.0016,
        3,
      ),
    );
  }
  g.add(
    tyre,
    rim,
    new THREE.Mesh(
      mergeGeometries(spokes),
      plain({ color: 0xc9ccd0, roughness: 0.35, metalness: 0.8 }),
    ),
  );
  const pivot = new THREE.Group();
  g.rotation.y = Math.PI / 2;
  pivot.add(g);
  return pivot;
}

const TQ = new THREE.Quaternion();
const Q1 = new THREE.Quaternion();
const Q2 = new THREE.Quaternion();
const Q3 = new THREE.Quaternion();
const EU = new THREE.Euler();
const P1 = new THREE.Vector3();
const P2 = new THREE.Vector3();

export class Rider {
  readonly root = new THREE.Group();
  private readonly tilt = new THREE.Group();
  private readonly fork = new THREE.Group();
  private readonly front = wheel();
  private readonly rear = wheel();
  private readonly cranks = new THREE.Group();
  private readonly pedals: THREE.Mesh[] = [];
  readonly body: Character;
  private readonly footRest: THREE.Quaternion[] = [];
  private readonly mix = { idle: 1, sprint: 0, brake: 0, hop: 0 };
  private hopAt = 1;
  private idleAt = 0;
  private ding = 0;
  private glance = 0;
  private readonly screen: THREE.CanvasTexture;
  private readonly ctx: CanvasRenderingContext2D;
  /** Anchors for the first-person camera. */
  readonly eye = new THREE.Object3D();
  private shown = '';

  constructor(cast: Cast, palette: Palette = PLAYER, paintColor = 0xb8431f) {
    const paint = plain({ color: paintColor, roughness: 0.32, metalness: 0.25 });
    const black = plain({ color: 0x17181a, roughness: 0.6 });
    const alloy = plain({ color: 0xaeb2b6, roughness: 0.32, metalness: 0.8 });
    const seatTop = V(0, 0.93, 0.27);
    const seatLug = V(0, 0.76, 0.215);
    const axle = V(0, WHEEL_R, 0.5);
    const headLow = V(0, 0.68, -0.475);

    const frame = new THREE.Mesh(
      mergeGeometries([
        tube(BB, seatLug, 0.017),
        tube(seatLug, V(0, 0.82, -0.435), 0.016),
        tube(BB, V(0, 0.72, -0.462), 0.021),
        tube(headLow, HEAD, 0.024),
        ...[-1, 1].flatMap((s) => [
          tube(BB.clone().setX(s * 0.03), axle.clone().setX(s * 0.065), 0.0095),
          tube(seatLug.clone().setX(s * 0.02), axle.clone().setX(s * 0.065), 0.008),
        ]),
      ]),
      paint,
    );
    const post = new THREE.Mesh(tube(seatLug, seatTop, 0.0135), alloy);
    const saddle = new THREE.Mesh(new THREE.SphereGeometry(0.14, 16, 10), black);
    saddle.scale.set(0.5, 0.2, 1);
    saddle.position.set(0, 0.945, 0.25);

    // Fork, bar and stem steer together about the head tube.
    this.fork.position.copy(HEAD);
    const rel = (v: THREE.Vector3) => v.clone().sub(HEAD);
    const fw = V(0, WHEEL_R, -0.535);
    const forkMesh = new THREE.Mesh(
      mergeGeometries(
        [-1, 1].flatMap((s) => [
          tube(rel(V(s * 0.045, 0.7, -0.47)), rel(V(s * 0.055, 0.5, -0.52)), 0.013),
          tube(rel(V(s * 0.055, 0.5, -0.52)), rel(fw.clone().setX(s * 0.055)), 0.013, 0.008),
        ]),
      ),
      paint,
    );
    const bar = new THREE.Mesh(
      mergeGeometries([
        tube(V(0, 0, 0), V(0, 0.07, -0.015), 0.016),
        tube(V(0, 0.065, 0), V(0, 0.095, -0.09), 0.017),
        tube(V(-0.12, 0.1, -0.09), V(0.12, 0.1, -0.09), 0.0155),
        ...[-1, 1].flatMap((s) => [
          tube(V(s * 0.12, 0.1, -0.09), V(s * 0.3, 0.125, -0.05), 0.013),
          tube(V(s * 0.22, 0.095, -0.1), V(s * 0.32, 0.08, -0.125), 0.005, 0.004, 6),
        ]),
      ]),
      alloy,
    );
    const grips = new THREE.Mesh(
      mergeGeometries(
        [-1, 1].map((s) => tube(V(s * 0.19, 0.11, -0.075), V(s * 0.325, 0.128, -0.044), 0.0175)),
      ),
      black,
    );
    const bell = new THREE.Mesh(
      new THREE.SphereGeometry(0.025, 14, 8, 0, 6.3, 0, 1.6),
      plain({ color: 0xc9973d, roughness: 0.22, metalness: 0.9 }),
    );
    bell.position.set(-0.105, 0.115, -0.09);
    // Bar-mounted computer with a live speed readout.
    const cv = document.createElement('canvas');
    cv.width = 128;
    cv.height = 160;
    this.ctx = cv.getContext('2d')!;
    this.screen = new THREE.CanvasTexture(cv);
    this.screen.colorSpace = THREE.SRGBColorSpace;
    const unit = new THREE.Mesh(new THREE.BoxGeometry(0.058, 0.012, 0.078), black);
    const lcd = new THREE.Mesh(
      new THREE.PlaneGeometry(0.048, 0.062),
      new THREE.MeshBasicMaterial({ map: this.screen }),
    );
    lcd.rotation.x = -Math.PI / 2;
    lcd.position.y = 0.0065;
    const mount = new THREE.Group();
    mount.add(unit, lcd);
    mount.position.set(0, 0.132, -0.115);
    mount.rotation.x = 0.55;
    this.front.position.copy(rel(fw));
    this.fork.add(forkMesh, bar, grips, bell, mount, this.front);
    this.rear.position.copy(axle);

    this.cranks.position.copy(BB);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.085, 0.007, 6, 30), alloy);
    ring.rotation.y = Math.PI / 2;
    ring.position.x = 0.05;
    const arms = new THREE.Mesh(
      mergeGeometries([
        tube(V(0.065, 0, 0), V(0.075, 0, -0.17), 0.01),
        tube(V(-0.065, 0, 0), V(-0.075, 0, 0.17), 0.01),
        tube(V(-0.065, 0, 0), V(0.065, 0, 0), 0.014),
      ]),
      alloy,
    );
    this.cranks.add(ring, arms);
    const chain = new THREE.Mesh(
      mergeGeometries([
        tube(V(0.05, BB.y + 0.083, BB.z), V(0.05, axle.y + 0.035, axle.z), 0.004, 0.004, 4),
        tube(V(0.05, BB.y - 0.083, BB.z), V(0.05, axle.y - 0.035, axle.z), 0.004, 0.004, 4),
      ]),
      black,
    );
    const lamp = new THREE.Mesh(
      new THREE.BoxGeometry(0.03, 0.04, 0.02),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 0.3, 0.2) }),
    );
    lamp.position.set(0, 0.82, 0.262);
    this.tilt.add(frame, post, saddle, this.fork, this.rear, this.cranks, chain, lamp);

    for (let i = 0; i < 2; i++) {
      const p = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.018, 0.09), black);
      this.pedals.push(p);
      this.tilt.add(p);
    }
    this.body = new Character(cast, 'Rider', palette, RIDER_CLIPS);
    this.tilt.add(this.body.root);
    this.root.updateMatrixWorld(true);
    for (const s of ['R', 'L'])
      this.footRest.push(this.body.bone(`foot${s}`).getWorldQuaternion(new THREE.Quaternion()));
    this.eye.position.set(0, 1.53, 0.17);
    this.tilt.add(this.eye);
    this.root.add(this.tilt);
    this.root.rotation.order = 'YXZ';
    this.root.traverse((o) => {
      if (o instanceof THREE.Mesh) o.castShadow = o.receiveShadow = true;
    });
  }

  /** Merge the static bike parts for riders seen only from outside. */
  simplify() {
    this.root.updateMatrixWorld(true);
    const inv = this.tilt.matrixWorld.clone().invert();
    const groups = new Map<THREE.Material, { geo: THREE.BufferGeometry[]; from: THREE.Mesh[] }>();
    for (const part of [...this.tilt.children]) {
      if (part === this.cranks || part === this.rear || part === this.body.root) continue;
      if (this.pedals.includes(part as THREE.Mesh)) continue;
      part.traverse((o) => {
        if (!(o instanceof THREE.Mesh) || o.material instanceof THREE.MeshBasicMaterial) return;
        for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p === this.front) return;
        const g = groups.get(o.material) ?? { geo: [], from: [] };
        g.geo.push(o.geometry.clone().applyMatrix4(inv.clone().multiply(o.matrixWorld)));
        g.from.push(o);
        groups.set(o.material, g);
      });
    }
    for (const [m, g] of groups) {
      for (const f of g.from) f.removeFromParent();
      const mesh = new THREE.Mesh(mergeGeometries(g.geo), m);
      mesh.castShadow = mesh.receiveShadow = true;
      this.tilt.add(mesh);
    }
  }

  /** Left thumb goes to the bell. */
  ring() {
    this.ding = 1;
  }

  update(b: Ridden, first: boolean, dt: number) {
    const v = b.view;
    const m = this.mix;
    const { body } = this;
    m.idle = damp(m.idle, b.resting ? 1 : 0, b.resting ? 4.5 : 9, dt);
    m.sprint = damp(m.sprint, b.sprinting ? 1 : 0, 6, dt);
    m.brake = damp(m.brake, b.braking && b.speed > 1.5 ? 1 : 0, 7, dt);
    if (b.airborne && this.hopAt >= 0.6) this.hopAt = 0;
    // Hold the tuck until the wheels are back down.
    this.hopAt = Math.min(b.airborne ? 0.45 : 1, this.hopAt + dt * 1.35);
    m.hop = damp(m.hop, b.airborne || this.hopAt < 0.9 ? 1 : 0, 16, dt);
    this.idleAt = b.resting ? this.idleAt + dt / 6 : 0;
    this.ding = Math.max(0, this.ding - dt * 2.6);
    this.glance = damp(this.glance, b.steer, 5, dt);

    this.root.position.set(v.x, v.y, v.z);
    this.root.rotation.set(b.pitch, -v.heading, 0);
    // Right pedal height is sin(a) and it turns forward over the top, so the clip runs against the crank.
    const a = -b.crank;
    const push = Math.cos(a + 0.2);
    // Positive lean is a right turn; roll about the contact patch. Standing on the pedals rocks the bike.
    this.tilt.rotation.z = -v.lean + m.idle * IDLE_LEAN + m.sprint * push * 0.085;
    this.tilt.position.y = b.jolt * 0.5;
    this.fork.rotation.y = -b.steer * 0.9 - m.idle * 0.12;
    this.front.rotation.x = this.rear.rotation.x = -b.wheel;
    this.cranks.rotation.x = -b.crank;

    const u = a / (Math.PI * 2);
    let left = 1;
    const share = (w: number) => {
      const s = left * (w < 0.002 ? 0 : w > 0.998 ? 1 : w);
      left -= s;
      return s;
    };
    body.set('Hop', share(m.hop), Math.min(this.hopAt, 0.999));
    body.set('Idle', share(m.idle), this.idleAt);
    body.set('Brake', share(m.brake), u);
    body.set('Sprint', share(m.sprint), u);
    body.set('Pedal', left, u);
    body.armsOnly = first;
    body.apply();

    // The clips are close already; these pins absorb steering, blending and coasting.
    this.tilt.getWorldQuaternion(TQ);
    // Shoulders follow the bars, which keeps the outer hand within reach.
    EU.set(-Math.abs(b.steer) * 0.12, -b.steer * 0.42, 0);
    body.turn('spine', Q1.copy(TQ).multiply(Q2.setFromEuler(EU)).multiply(Q3.copy(TQ).invert()));
    if (!first) {
      EU.set(0, -this.glance * 0.5, v.lean * 0.5);
      body.turn('head', Q1.copy(TQ).multiply(Q2.setFromEuler(EU)).multiply(Q3.copy(TQ).invert()));
    }
    for (let i = 0; i < 2; i++) {
      const s = i ? -1 : 1;
      const n = i ? 'L' : 'R';
      const angle = a + (i ? Math.PI : 0);
      const ped = this.pedals[i].position.set(
        s * 0.12,
        BB.y + Math.sin(angle) * 0.17,
        BB.z - Math.cos(angle) * 0.17,
      );
      const foot = body.bone(`foot${n}`);
      foot.getWorldQuaternion(Q1);
      // Offset from ball to ankle, carried by the foot's current rotation.
      Q2.copy(Q1).multiply(Q3.copy(this.footRest[i]).invert());
      P1.copy(BALL)
        .setX(BALL.x * s)
        .applyQuaternion(Q2)
        .negate();
      P2.copy(ped).setY(ped.y + 0.01);
      this.tilt.localToWorld(P2).add(P1);
      if (i) P2.lerp(P1.setFromMatrixPosition(foot.matrixWorld), m.idle);
      body.reach(`thigh${n}`, `shin${n}`, `foot${n}`, P2, Q1.clone());

      if (first) {
        // Start the arms below the frame edge rather than inside the camera.
        const up = body.bone(`uarm${n}`);
        up.position.copy(
          up.parent!.worldToLocal(this.tilt.localToWorld(P1.set(s * 0.24, 1.27, 0.02))),
        );
        up.updateMatrixWorld(true);
      }
      const ring = i ? Math.sin(Math.min(1, this.ding) * Math.PI) : 0;
      P2.copy(WRIST).setX(WRIST.x * s + ring * 0.085);
      this.fork.localToWorld(P2);
      const hand = body.bone(`hand${n}`);
      hand.getWorldQuaternion(Q1);
      Q2.setFromAxisAngle(UP, this.fork.rotation.y);
      Q1.premultiply(Q3.copy(TQ).invert()).premultiply(Q2).premultiply(TQ);
      if (first) {
        // Elbows drop out of view instead of rising beside the camera.
        body.aim(`uarm${n}`, `farm${n}`, this.tilt.localToWorld(P1.set(s * 0.33, 1.03, -0.16)));
        body.aim(`farm${n}`, `hand${n}`, P2);
      }
      body.reach(`uarm${n}`, `farm${n}`, `hand${n}`, P2, Q1.clone());
    }
    const mph = Math.abs(b.speed * 2.23694);
    const text = `${mph.toFixed(1)}|${(b.distance / 1609.344).toFixed(2)}`;
    if (first && text !== this.shown) {
      this.shown = text;
      const g = this.ctx;
      const [sp, di] = text.split('|');
      g.fillStyle = '#c8d0bd';
      g.fillRect(0, 0, 128, 160);
      g.fillStyle = '#1c211b';
      g.textAlign = 'center';
      g.font = '600 74px "Barlow Condensed", sans-serif';
      g.fillText(sp, 64, 78);
      g.font = '500 24px "Barlow Condensed", sans-serif';
      g.fillText('MPH', 64, 104);
      g.fillText(`${di} MI`, 64, 144);
      this.screen.needsUpdate = true;
    }
  }
}
