/** Characters modelled and animated in Blender (blender/characters.py), plus the runtime IK that pins hands and feet. */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { patch } from './materials';

export type Look = 'Rider' | 'WalkerA' | 'WalkerB';
export type Clip =
  'Pedal' | 'Sprint' | 'Brake' | 'Hop' | 'Idle' | 'Walk' | 'Jog' | 'Stand' | 'Wave';
/** Colours in the order of REGIONS in characters.py. */
export type Palette = {
  skin: number;
  top: number;
  bottom: number;
  shoe: number;
  sole: number;
  hair: number;
  dark: number;
  accent: number;
};
const ORDER = ['skin', 'top', 'bottom', 'shoe', 'sole', 'hair', 'dark', 'accent'] as const;

export type Cast = {
  scenes: Record<Look, THREE.Object3D>;
  clips: Map<string, THREE.AnimationClip>;
};

export async function loadPeople(url: string): Promise<Cast> {
  const gltf = await new GLTFLoader().loadAsync(url);
  const only = (name: Look) => {
    const c = clone(gltf.scene);
    for (const o of ['Rider', 'WalkerA', 'WalkerB'])
      if (o !== name) c.getObjectByName(o)?.removeFromParent();
    return c;
  };
  return {
    scenes: { Rider: only('Rider'), WalkerA: only('WalkerA'), WalkerB: only('WalkerB') },
    clips: new Map(gltf.animations.map((a) => [a.name, a])),
  };
}

function material(p: Palette) {
  const uPal = { value: ORDER.map((k) => new THREE.Color(p[k])) };
  const uArms = { value: 0 };
  const m = patch(new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }), 'people', {
    vertPars: 'varying vec2 vReg;',
    vert: 'vReg = uv;',
    fragPars: 'uniform vec3 uPal[8]; uniform float uArms; varying vec2 vReg;',
    color: `int reg = int(vReg.x + .5);
      if (uArms > .5 && (vReg.y < .4 || reg == 1)) discard;
      diffuseColor.rgb = uPal[reg];`,
    rough: 'roughnessFactor = reg == 0 ? .62 : reg == 7 ? .38 : reg == 6 ? .42 : .86;',
  });
  const base = m.onBeforeCompile;
  m.onBeforeCompile = (s, r) => {
    base.call(m, s, r);
    Object.assign(s.uniforms, { uPal, uArms });
  };
  return { m, uArms };
}

const A = new THREE.Vector3();
const B = new THREE.Vector3();
const C = new THREE.Vector3();
const T = new THREE.Vector3();
const N = new THREE.Vector3();
const Q = new THREE.Quaternion();
const P = new THREE.Quaternion();

export class Character {
  readonly root = new THREE.Group();
  readonly mesh: THREE.SkinnedMesh;
  private readonly bones = new Map<string, THREE.Object3D>();
  private readonly mixer: THREE.AnimationMixer;
  private readonly actions = new Map<Clip, THREE.AnimationAction>();
  /** Pose as the mixer left it, before IK. */
  private readonly clean: { bone: THREE.Object3D; q: THREE.Quaternion; p: THREE.Vector3 }[] = [];
  private readonly arms: { value: number };

  constructor(cast: Cast, look: Look, palette: Palette, clips: Clip[]) {
    const body = clone(cast.scenes[look]);
    this.root.add(body);
    this.mesh = body.getObjectByName(look) as THREE.SkinnedMesh;
    const { m, uArms } = material(palette);
    this.mesh.material = m;
    this.arms = uArms;
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    // Generous fixed bounds: skinning on the CPU just to cull would cost more than it saves.
    this.mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.95, 0), 1.4);
    body.traverse((o) => {
      if (!(o instanceof THREE.Bone)) return;
      this.bones.set(o.name, o);
      this.clean.push({ bone: o, q: o.quaternion.clone(), p: o.position.clone() });
    });
    this.mixer = new THREE.AnimationMixer(body);
    for (const c of clips) {
      const a = this.mixer.clipAction(cast.clips.get(c)!);
      a.play();
      a.weight = 0;
      this.actions.set(c, a);
    }
  }

  set armsOnly(v: boolean) {
    this.arms.value = v ? 1 : 0;
    this.mesh.frustumCulled = !v;
  }

  /** `at` is the position in the clip, 0 to 1. Weights across the clips in use should add up to 1. */
  set(clip: Clip, weight: number, at: number) {
    const a = this.actions.get(clip)!;
    a.enabled = weight > 0.001;
    a.weight = weight;
    a.time = (at - Math.floor(at)) * a.getClip().duration;
  }
  duration(clip: Clip) {
    return this.actions.get(clip)!.getClip().duration;
  }
  apply() {
    // The mixer only writes values that changed since its last write, so undo last frame's IK and turns first;
    // otherwise they would pile up whenever a clip holds still.
    for (const c of this.clean) {
      c.bone.quaternion.copy(c.q);
      c.bone.position.copy(c.p);
    }
    this.mixer.update(0);
    for (const c of this.clean) {
      c.q.copy(c.bone.quaternion);
      c.p.copy(c.bone.position);
    }
    this.root.updateMatrixWorld(true);
  }

  bone(name: string) {
    return this.bones.get(name)!;
  }
  /** Turn a bone by a world-space rotation. */
  turn(name: string, q: THREE.Quaternion) {
    const b = this.bone(name);
    b.parent!.getWorldQuaternion(P);
    b.quaternion.premultiply(P).premultiply(q).premultiply(P.invert());
    b.updateMatrixWorld(true);
  }

  /** Point the bone from its own joint so that `child` lies toward a world position. */
  aim(name: string, child: string, target: THREE.Vector3) {
    A.setFromMatrixPosition(this.bone(name).matrixWorld);
    C.setFromMatrixPosition(this.bone(child).matrixWorld).sub(A).normalize();
    T.copy(target).sub(A).normalize();
    this.turn(name, Q.setFromUnitVectors(C, T));
  }

  /** Two-bone IK: move `end` to a world position, keeping the elbow or knee on the side the clip put it. */
  reach(
    upper: string,
    lower: string,
    end: string,
    target: THREE.Vector3,
    facing: THREE.Quaternion,
  ) {
    const at = (n: string, v: THREE.Vector3) => v.setFromMatrixPosition(this.bone(n).matrixWorld);
    at(upper, A);
    at(lower, B);
    at(end, C);
    const la = A.distanceTo(B);
    const lb = B.distanceTo(C);
    const d = Math.min(Math.max(A.distanceTo(target), Math.abs(la - lb) + 0.01), la + lb - 0.003);
    N.crossVectors(B.clone().sub(A), T.copy(C).sub(B));
    if (N.lengthSq() > 1e-10) {
      N.normalize();
      const now = Math.acos(
        THREE.MathUtils.clamp((la * la + lb * lb - A.distanceToSquared(C)) / (2 * la * lb), -1, 1),
      );
      const want = Math.acos(
        THREE.MathUtils.clamp((la * la + lb * lb - d * d) / (2 * la * lb), -1, 1),
      );
      this.turn(lower, Q.setFromAxisAngle(N, now - want));
    }
    at(end, C);
    C.sub(A).normalize();
    T.copy(target).sub(A).normalize();
    this.turn(upper, Q.setFromUnitVectors(C, T));
    const e = this.bone(end);
    e.parent!.getWorldQuaternion(P);
    e.quaternion.copy(P.invert().multiply(facing));
    e.updateMatrixWorld(true);
  }
}
