/** Bicycle and rider model with two-bone leg and arm IK. Forward is -z, wheels touch y = 0. */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { plain } from './materials';
import type { Bike } from './bike';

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
const HIP = V(0, 0.98, 0.2);
const SHOULDER = V(0, 1.4, -0.2);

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

class Limb {
  readonly a: THREE.Mesh;
  readonly b: THREE.Mesh;
  private readonly la: number;
  private readonly lb: number;
  constructor(
    parent: THREE.Object3D,
    la: number,
    lb: number,
    ra: number,
    rb: number,
    rc: number,
    ma: THREE.Material,
    mb: THREE.Material,
  ) {
    this.la = la;
    this.lb = lb;
    const cap = (r0: number, r1: number, l: number) =>
      mergeGeometries([
        new THREE.CylinderGeometry(r1, r0, l, 12, 1).translate(0, l / 2, 0),
        new THREE.SphereGeometry(r0, 12, 8),
        new THREE.SphereGeometry(r1, 12, 8).translate(0, l, 0),
      ]);
    this.a = new THREE.Mesh(cap(ra, rb, la), ma);
    this.b = new THREE.Mesh(cap(rb * 0.98, rc, lb), mb);
    parent.add(this.a, this.b);
  }
  /** Solve from `root` to `tip`, bending toward `pole`. */
  solve(root: THREE.Vector3, tip: THREE.Vector3, pole: THREE.Vector3) {
    const d = tip.clone().sub(root);
    const L = Math.min(d.length(), this.la + this.lb - 0.002);
    d.normalize();
    const x = (this.la ** 2 - this.lb ** 2 + L * L) / (2 * L);
    const h = Math.sqrt(Math.max(0, this.la ** 2 - x * x));
    const n = pole.clone().addScaledVector(d, -pole.dot(d)).normalize();
    const mid = root.clone().addScaledVector(d, x).addScaledVector(n, h);
    this.a.position.copy(root);
    this.a.quaternion.setFromUnitVectors(UP, mid.clone().sub(root).normalize());
    this.b.position.copy(mid);
    this.b.quaternion.setFromUnitVectors(
      UP,
      root.clone().addScaledVector(d, L).sub(mid).normalize(),
    );
  }
}

export class Rider {
  readonly root = new THREE.Group();
  private readonly tilt = new THREE.Group();
  private readonly fork = new THREE.Group();
  private readonly front = wheel();
  private readonly rear = wheel();
  private readonly cranks = new THREE.Group();
  private readonly pedals: THREE.Mesh[] = [];
  private readonly legs: Limb[];
  private readonly feet: THREE.Mesh[] = [];
  private readonly arms: Limb[];
  private readonly hands: THREE.Mesh[] = [];
  private readonly upper = new THREE.Group();
  private readonly screen: THREE.CanvasTexture;
  private readonly ctx: CanvasRenderingContext2D;
  /** Anchors for the first-person camera. */
  readonly eye = new THREE.Object3D();
  private shown = '';

  constructor() {
    const paint = plain({ color: 0xb8431f, roughness: 0.32, metalness: 0.25 });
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

    // Rider.
    const skin = plain({ color: 0x9a6a4a, roughness: 0.65 });
    const jersey = plain({ color: 0xe9e2d0, roughness: 0.85 });
    const shorts = plain({ color: 0x20262c, roughness: 0.85 });
    const shoe = plain({ color: 0xd8d8d4, roughness: 0.6 });
    this.legs = [1, -1].map(
      () => new Limb(this.tilt, 0.43, 0.44, 0.083, 0.055, 0.036, shorts, skin),
    );
    for (let i = 0; i < 2; i++) {
      const p = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.018, 0.09), black);
      const f = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.042, 0.17, 4, 10)
          .rotateX(Math.PI / 2)
          .scale(0.95, 0.85, 1)
          .translate(0, 0.045, -0.03),
        shoe,
      );
      this.pedals.push(p);
      this.feet.push(f);
      this.tilt.add(p, f);
    }
    const torso = new THREE.Mesh(
      mergeGeometries([
        tube(HIP, SHOULDER, 0.135, 0.165, 16),
        new THREE.SphereGeometry(0.165, 16, 12)
          .scale(1.12, 0.75, 0.9)
          .translate(SHOULDER.x, SHOULDER.y, SHOULDER.z),
      ]),
      jersey,
    );
    torso.scale.x = 1.12;
    const hips = new THREE.Mesh(
      new THREE.SphereGeometry(0.155, 16, 12).scale(1.12, 0.85, 1).translate(HIP.x, HIP.y, HIP.z),
      shorts,
    );
    const neck = new THREE.Mesh(tube(V(0, 1.45, -0.22), V(0, 1.58, -0.27), 0.055), skin);
    const head = new THREE.Mesh(
      new THREE.SphereGeometry(0.105, 18, 14).scale(0.88, 1.12, 1).translate(0, 1.65, -0.3),
      skin,
    );
    const helmet = new THREE.Mesh(
      new THREE.SphereGeometry(0.132, 20, 10, 0, 6.3, 0, 1.65)
        .scale(0.92, 0.92, 1.18)
        .translate(0, 1.68, -0.285),
      plain({ color: 0xb8431f, roughness: 0.35 }),
    );
    const vents = new THREE.Mesh(
      mergeGeometries(
        [-0.05, 0, 0.05].map((x) =>
          new THREE.TorusGeometry(0.13, 0.008, 4, 20, 2.2)
            .rotateY(Math.PI / 2)
            .rotateX(0.45)
            .translate(x, 1.68, -0.285),
        ),
      ),
      black,
    );
    this.upper.add(torso, neck, head, helmet, vents, hips);
    this.tilt.add(this.upper);
    this.arms = [1, -1].map(
      () => new Limb(this.tilt, 0.29, 0.28, 0.052, 0.04, 0.029, jersey, skin),
    );
    for (let i = 0; i < 2; i++) {
      const h = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.03, 0.055, 4, 10).rotateZ(Math.PI / 2),
        black,
      );
      this.hands.push(h);
      this.tilt.add(h);
    }
    this.eye.position.set(0, 1.53, 0.17);
    this.tilt.add(this.eye);
    this.root.add(this.tilt);
    this.root.rotation.order = 'YXZ';
    this.root.traverse((o) => {
      if (o instanceof THREE.Mesh) o.castShadow = o.receiveShadow = true;
    });
  }

  update(b: Bike, first: boolean) {
    const v = b.view;
    this.root.position.set(v.x, v.y, v.z);
    this.root.rotation.set(b.pitch, -v.heading, 0);
    // Positive lean is a right turn; roll about the contact patch.
    this.tilt.rotation.z = -v.lean;
    this.tilt.position.y = b.jolt * 0.5;
    this.fork.rotation.set(0, -b.steer * 0.9, 0);
    this.front.rotation.x = this.rear.rotation.x = -b.wheel;
    this.cranks.rotation.x = -b.crank;
    this.upper.visible = !first;

    const sway = b.sprinting ? Math.sin(b.crank) * 0.035 : 0;
    this.upper.position.set(sway, b.sprinting ? 0.05 : 0, b.sprinting ? -0.05 : 0);
    for (let i = 0; i < 2; i++) {
      const s = i ? -1 : 1;
      const a = b.crank + (i ? Math.PI : 0);
      const ped = V(s * 0.12, BB.y + Math.sin(a) * 0.17, BB.z - Math.cos(a) * 0.17);
      this.pedals[i].position.copy(ped);
      this.feet[i].position.copy(ped);
      this.feet[i].rotation.x = -0.18 + Math.sin(a) * 0.16;
      this.legs[i].solve(
        V(s * 0.085 + sway, HIP.y + this.upper.position.y, HIP.z + this.upper.position.z),
        ped.clone().add(V(0, 0.09, 0.06)),
        V(s * 0.12, 0.3, -1),
      );
      this.legs[i].a.visible = this.legs[i].b.visible = true;
      const grip = V(s * 0.265, 0.132, -0.058)
        .applyEuler(this.fork.rotation)
        .add(HEAD);
      this.hands[i].position.copy(grip);
      this.hands[i].rotation.y = this.fork.rotation.y + s * 0.2;
      // In first person the arms start from below the frame edge rather than inside the camera.
      const root = first
        ? V(s * 0.24, 1.27, 0.02)
        : V(
            s * 0.185 + sway,
            SHOULDER.y + this.upper.position.y,
            SHOULDER.z + this.upper.position.z,
          );
      this.arms[i].solve(root, grip.clone().add(V(0, 0.02, 0.03)), V(s * 0.8, -0.7, 0.3));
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
