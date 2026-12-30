/** Sun, sky, haze, rain and planar reflections. */
import * as THREE from 'three';
import { SUN_DIR, U, skyMaterial } from './materials';
import { damp, lerp } from './util';

const CLEAR = {
  fog: new THREE.Color(0.86, 0.6, 0.42),
  glow: new THREE.Color(1.6, 0.74, 0.24),
  zenith: new THREE.Color(0.15, 0.25, 0.45),
  sun: new THREE.Color(1, 0.58, 0.28),
  sunI: 6.4,
  fogD: 0.00023,
  lit: 0.09,
  env: 0.8,
  exposure: 0.84,
};
const STORM = {
  fog: new THREE.Color(0.25, 0.275, 0.3),
  glow: new THREE.Color(0.05, 0.045, 0.03),
  zenith: new THREE.Color(0.11, 0.125, 0.145),
  sun: new THREE.Color(0.7, 0.8, 1),
  sunI: 0.12,
  fogD: 0.00062,
  lit: 0.42,
  env: 1.25,
  exposure: 1.12,
};

export class Atmosphere {
  readonly sun = new THREE.DirectionalLight(0xffffff, 1);
  private readonly sky: THREE.Mesh;
  private readonly rain: THREE.LineSegments;
  private readonly pmrem: THREE.PMREMGenerator;
  private readonly envScene = new THREE.Scene();
  private env: THREE.WebGLRenderTarget | null = null;
  private envAt = -1;
  private rainTarget = 0;
  private flashIn = 6;
  private flash = 0;
  /** Set to the delay until thunder when lightning strikes. */
  onThunder: (delay: number) => void = () => {};

  private readonly target: THREE.WebGLRenderTarget;
  private readonly mirrorCam = new THREE.PerspectiveCamera();
  /** 0 disables planar reflections. */
  reflectionScale = 0.5;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
  ) {
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), skyMaterial());
    this.sky.scale.setScalar(9000);
    this.sky.renderOrder = -10;
    this.sky.frustumCulled = false;
    scene.add(this.sky);

    const s = this.sun;
    s.castShadow = true;
    s.shadow.mapSize.set(2048, 2048);
    const c = s.shadow.camera;
    c.left = c.bottom = -85;
    c.right = c.top = 85;
    c.near = 1;
    c.far = 1900;
    s.shadow.bias = -0.0004;
    s.shadow.normalBias = 0.12;
    scene.add(s, s.target);

    // Rain streaks wrap around the camera in the vertex shader.
    const N = 5000;
    const p = new Float32Array(N * 6);
    const e = new Float32Array(N * 2);
    for (let i = 0; i < N; i++) {
      const v = [Math.random() * 36, Math.random() * 18, Math.random() * 36];
      p.set([...v, ...v], i * 6);
      e[i * 2 + 1] = 1;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(p, 3));
    g.setAttribute('tail', new THREE.BufferAttribute(e, 1));
    this.rain = new THREE.LineSegments(
      g,
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: U,
        vertexShader: `attribute float tail; uniform float uTime; varying float vA;
          void main(){ vec3 v=vec3(1.6,-13.,.7); vec3 q=position+v*uTime; q=mod(q-cameraPosition,vec3(36.,18.,36.))-vec3(18.,9.,18.); vA=(1.-tail)*smoothstep(18.,6.,length(q.xz)); q-=v*tail*.045; gl_Position=projectionMatrix*viewMatrix*vec4(q+cameraPosition,1.); }`,
        fragmentShader:
          'varying float vA; uniform float uRain; uniform vec3 uFogCol; void main(){ gl_FragColor=vec4(uFogCol*1.9+.12,vA*uRain*.42); }',
      }),
    );
    this.rain.frustumCulled = false;
    this.rain.visible = false;
    scene.add(this.rain);

    this.pmrem = new THREE.PMREMGenerator(renderer);
    const envSky = new THREE.Mesh(this.sky.geometry, this.sky.material);
    envSky.scale.setScalar(50);
    envSky.frustumCulled = false;
    this.envScene.add(envSky);
    this.target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType });
    U.uRefl.value = this.target.texture;
    this.blend(0);
    this.refreshEnv();
  }

  get raining() {
    return this.rainTarget > 0;
  }
  setRain(on: boolean, instant = false) {
    this.rainTarget = on ? 1 : 0;
    if (instant) {
      U.uRain.value = U.uWet.value = this.rainTarget;
      this.blend(this.rainTarget);
      this.refreshEnv();
    }
  }

  private blend(k: number) {
    U.uFogCol.value.lerpColors(CLEAR.fog, STORM.fog, k);
    U.uFogSun.value.lerpColors(CLEAR.glow, STORM.glow, k);
    U.uZenith.value.lerpColors(CLEAR.zenith, STORM.zenith, k);
    U.uFogD.value = lerp(CLEAR.fogD, STORM.fogD, k);
    U.uLit.value = lerp(CLEAR.lit, STORM.lit, k);
    this.sun.color.lerpColors(CLEAR.sun, STORM.sun, k);
    this.sun.intensity = lerp(CLEAR.sunI, STORM.sunI, k);
    this.scene.environmentIntensity = lerp(CLEAR.env, STORM.env, k);
    this.renderer.toneMappingExposure = lerp(CLEAR.exposure, STORM.exposure, k);
  }

  private refreshEnv() {
    const old = this.env;
    this.env = this.pmrem.fromScene(this.envScene, 0, 0.1, 100);
    this.scene.environment = this.env.texture;
    old?.dispose();
    this.envAt = U.uRain.value;
  }

  update(dt: number, camera: THREE.Camera, focus: THREE.Vector3) {
    U.uTime.value += dt;
    const r = damp(U.uRain.value, this.rainTarget, 0.7, dt);
    U.uRain.value = Math.abs(r - this.rainTarget) < 0.002 ? this.rainTarget : r;
    // Streets wet quickly and dry slowly.
    U.uWet.value = this.rainTarget
      ? Math.min(1, U.uWet.value + dt * 0.3)
      : Math.max(0, U.uWet.value - dt * 0.035);
    this.blend(U.uRain.value);
    if (
      Math.abs(U.uRain.value - this.envAt) > 0.22 ||
      (U.uRain.value === this.rainTarget && this.envAt !== this.rainTarget)
    )
      this.refreshEnv();
    this.rain.visible = U.uRain.value > 0.02;

    if (this.rainTarget && (this.flashIn -= dt) < 0) {
      this.flash = 1;
      this.flashIn = 7 + Math.random() * 16;
      this.onThunder(0.6 + Math.random() * 2.6);
    }
    this.flash = Math.max(0, this.flash - dt * 2.6);
    U.uFlash.value = this.flash * (0.55 + 0.45 * Math.sin(this.flash * 40)) * U.uRain.value;

    this.sky.position.copy(camera.getWorldPosition(new THREE.Vector3()));
    // Snap the shadow frustum to its texels so shadows do not crawl.
    const texel = 170 / 2048;
    const right = new THREE.Vector3(SUN_DIR.z, 0, -SUN_DIR.x).normalize();
    const up = new THREE.Vector3().crossVectors(SUN_DIR, right);
    const a = Math.round(focus.dot(right) / texel) * texel;
    const b = Math.round(focus.dot(up) / texel) * texel;
    const c = focus.dot(SUN_DIR);
    const p = right.multiplyScalar(a).addScaledVector(up, b).addScaledVector(SUN_DIR, c);
    this.sun.target.position.copy(p);
    this.sun.position.copy(p).addScaledVector(SUN_DIR, 1500);
  }

  /** Renders the scene mirrored in the plane y = `level`: the street when wet, otherwise the bayou. */
  reflect(camera: THREE.PerspectiveCamera, level: number, hide: THREE.Object3D[]) {
    U.uReflOn.value = 0;
    if (this.reflectionScale <= 0) return;
    const size = this.renderer
      .getDrawingBufferSize(new THREE.Vector2())
      .multiplyScalar(this.reflectionScale)
      .floor();
    if (this.target.width !== size.x || this.target.height !== size.y)
      this.target.setSize(size.x, size.y);
    const m = this.mirrorCam;
    m.fov = camera.fov;
    m.aspect = camera.aspect;
    m.near = camera.near;
    m.far = camera.far;
    m.updateProjectionMatrix();
    const pos = camera.getWorldPosition(new THREE.Vector3());
    const q = camera.getWorldQuaternion(new THREE.Quaternion());
    const look = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
    m.position.set(pos.x, 2 * level - pos.y, pos.z);
    look.y *= -1;
    up.y *= -1;
    // Same construction as three's Reflector: a proper camera under the plane, looked up through world position.
    m.up.copy(up).negate();
    m.lookAt(m.position.clone().add(look));
    m.updateMatrixWorld();
    U.uReflM.value.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    U.uReflM.value.multiply(m.projectionMatrix).multiply(m.matrixWorldInverse);
    // Oblique near plane keeps everything under the mirror out of the picture.
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -level + 0.02).applyMatrix4(
      m.matrixWorldInverse,
    );
    const clip = new THREE.Vector4(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
    const P = m.projectionMatrix.elements;
    const v = new THREE.Vector4(
      (Math.sign(clip.x) + P[8]) / P[0],
      (Math.sign(clip.y) + P[9]) / P[5],
      -1,
      (1 + P[10]) / P[14],
    );
    clip.multiplyScalar(2 / clip.dot(v));
    P[2] = clip.x;
    P[6] = clip.y;
    P[10] = clip.z + 1;
    P[14] = clip.w;
    m.projectionMatrixInverse.copy(m.projectionMatrix).invert();

    const vis = hide.map((o) => o.visible);
    hide.forEach((o) => (o.visible = false));
    const rain = this.rain.visible;
    this.rain.visible = false;
    const auto = this.renderer.shadowMap.autoUpdate;
    this.renderer.shadowMap.autoUpdate = false;
    // The target must not be bound for reading while it is being drawn.
    U.uRefl.value = null;
    this.renderer.setRenderTarget(this.target);
    this.renderer.clear();
    this.renderer.render(this.scene, m);
    this.renderer.setRenderTarget(null);
    U.uRefl.value = this.target.texture;
    this.renderer.shadowMap.autoUpdate = auto;
    this.rain.visible = rain;
    hide.forEach((o, i) => (o.visible = vis[i]));
    U.uReflOn.value = 1;
    U.uReflY.value = level;
  }
}
