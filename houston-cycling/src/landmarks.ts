/** Hand-built Houston landmarks at their surveyed positions. */
import * as THREE from 'three';
import type { Building, City, Pt } from './data';
import { type BuildingIndex, extrude } from './buildings';
import type { HeightField } from './heightfield';
import { U, patch, plain } from './materials';
import { L } from './places';
import { GeoBuf, centroid, inRing } from './util';

const OFFICE = 3;
const GLASS = 4;
const RIBBON = 8; // tall curtain wall with bright floor bands
const STONE = 6;

const find = (city: City, re: RegExp, near: Pt, r = 90): Building[] =>
  city.buildings.filter((b) => {
    if (!re.test(b.name)) return false;
    const c = centroid(b.ring);
    return Math.hypot(c[0] - near[0], c[1] - near[1]) < r;
  });

const circle = (cx: number, cz: number, rx: number, rz: number, n: number, rot = 0): Pt[] =>
  Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    const x = Math.cos(a) * rx;
    const z = Math.sin(a) * rz;
    return [cx + x * Math.cos(rot) - z * Math.sin(rot), cz + x * Math.sin(rot) + z * Math.cos(rot)];
  });

/** JPMorgan Chase Tower, 305 m: a square prism with one corner sliced away to make the five-sided plan. */
function jpmorgan(g: GeoBuf, city: City, index: BuildingIndex): Pt[] {
  const real = find(city, /JPMorgan Chase Tower/i, L.jpmorgan)[0];
  const [cx, cz] = L.jpmorgan;
  // Surveyed corners when present; otherwise the same shape from published dimensions.
  const ring: Pt[] = real
    ? pentagon(real.ring)
    : (
        [
          [25, -8],
          [-10, -32],
          [-27, -13],
          [-20, 20],
          [1, 33],
        ] as Pt[]
      ).map(([x, z]) => [cx + x, cz + z]);
  const granite = new THREE.Color(0x8d9296);
  const glass = new THREE.Color(0x7f8d98);
  extrude(g, ring, 0, 297, OFFICE, 0.31, granite);
  // The sliced face is a single sheet of butt-jointed glass.
  let k = 0;
  let best = Infinity;
  const mid = centroid(ring);
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length];
    const d = Math.hypot((p[0] + q[0]) / 2 - mid[0] + 20, (p[1] + q[1]) / 2 - mid[1]);
    if (d < best) {
      best = d;
      k = i;
    }
  });
  const a = ring[k];
  const b = ring[(k + 1) % ring.length];
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const nx = (b[1] - a[1]) / len;
  const nz = -(b[0] - a[0]) / len;
  const at = (t: number, o: number): Pt => [
    a[0] + (b[0] - a[0]) * t + nx * o,
    a[1] + (b[1] - a[1]) * t + nz * o,
  ];
  extrude(g, [at(0.06, -1), at(0.94, -1), at(0.94, 0.5), at(0.06, 0.5)], 8, 294, GLASS, 0.4, glass);
  const inset = ring.map(([x, z]): Pt => [
    mid[0] + (x - mid[0]) * 0.82,
    mid[1] + (z - mid[1]) * 0.82,
  ]);
  extrude(g, inset, 297, 305, STONE, 0.2, granite.clone().multiplyScalar(0.8));
  index.add(ring, -20, 305);
  return ring;
}

/** The mapped outline has nine points because every corner is chamfered; keep the five longest faces. */
function pentagon(ring: Pt[]): Pt[] {
  const n = ring.length;
  const edges = ring.map((p, i) => ({
    i,
    p,
    q: ring[(i + 1) % n],
    l: Math.hypot(ring[(i + 1) % n][0] - p[0], ring[(i + 1) % n][1] - p[1]),
  }));
  const keep = [...edges]
    .sort((a, b) => b.l - a.l)
    .slice(0, 5)
    .sort((a, b) => a.i - b.i);
  return keep.map((e, i) => {
    const f = keep[(i + 1) % keep.length];
    // Intersect consecutive faces.
    const d1x = e.q[0] - e.p[0],
      d1z = e.q[1] - e.p[1],
      d2x = f.q[0] - f.p[0],
      d2z = f.q[1] - f.p[1];
    const den = d1x * d2z - d1z * d2x;
    const t = Math.abs(den) < 1e-6 ? 1 : ((f.p[0] - e.p[0]) * d2z - (f.p[1] - e.p[1]) * d2x) / den;
    return [e.p[0] + d1x * t, e.p[1] + d1z * t];
  });
}

/** Wells Fargo Plaza, 302 m: two quarter-cylinders of green glass slipped past each other. */
function wells(g: GeoBuf, city: City, index: BuildingIndex): Pt[] {
  const real = find(city, /Wells Fargo Plaza/i, L.wells)[0];
  const [cx, cz] = L.wells;
  const ring: Pt[] = real?.ring ?? slippedQuarters(cx, cz, 0.6);
  const green = new THREE.Color(0x7fa08f);
  extrude(g, ring, 0, 302, RIBBON, 0.52, green);
  const mid = centroid(ring);
  // Stainless mullion fins catch the sun along the curve.
  ring.forEach(([x, z], i) => {
    if (i % 2) return;
    const d = Math.hypot(x - mid[0], z - mid[1]) || 1;
    const px = (x - mid[0]) / d;
    const pz = (z - mid[1]) / d;
    extrude(
      g,
      [
        [x - pz * 0.18, z + px * 0.18],
        [x + pz * 0.18, z - px * 0.18],
        [x + pz * 0.18 + px * 0.5, z - px * 0.18 + pz * 0.5],
        [x - pz * 0.18 + px * 0.5, z + px * 0.18 + pz * 0.5],
      ],
      6,
      302.5,
      STONE,
      0.3,
      new THREE.Color(0xbfc4c2),
      { roof: false },
    );
  });
  extrude(
    g,
    ring.map(([x, z]): Pt => [mid[0] + (x - mid[0]) * 0.7, mid[1] + (z - mid[1]) * 0.7]),
    302,
    307,
    STONE,
    0.3,
    new THREE.Color(0x66716c),
  );
  index.add(ring, -20, 302);
  return ring;
}
function slippedQuarters(cx: number, cz: number, rot: number): Pt[] {
  const R = 36;
  const pts: Pt[] = [];
  for (let i = 0; i <= 12; i++)
    pts.push([
      -9 + Math.cos(((i / 12) * Math.PI) / 2) * R * 0.9,
      2 + Math.sin(((i / 12) * Math.PI) / 2) * R * 0.75,
    ]);
  for (let i = 0; i <= 12; i++)
    pts.push([
      9 - Math.cos(((i / 12) * Math.PI) / 2) * R * 0.9,
      -2 - Math.sin(((i / 12) * Math.PI) / 2) * R * 0.75,
    ]);
  return pts.map(([x, z]) => [
    cx + x * Math.cos(rot) - z * Math.sin(rot),
    cz + x * Math.sin(rot) + z * Math.cos(rot),
  ]);
}

/**
 * Bank of America Center (now TC Energy Center), 238 m: three red-granite slabs stepping up,
 * each finished with a Dutch-gothic stepped gable and obelisk finials.
 */
function bankOfAmerica(g: GeoBuf, index: BuildingIndex): Pt[] {
  const [cx, cz] = L.bankOfAmerica;
  // Block axes follow the downtown grid, which is rotated about 34 degrees.
  const ax: Pt = [0.828, 0.56]; // along the wide face
  const bx: Pt = [0.565, -0.825]; // through the three slabs
  const P = (u: number, v: number): Pt => [cx + ax[0] * u + bx[0] * v, cz + ax[1] * u + bx[1] * v];
  const rect = (u0: number, u1: number, v0: number, v1: number): Pt[] => [
    P(u0, v0),
    P(u1, v0),
    P(u1, v1),
    P(u0, v1),
  ];
  const red = new THREE.Color(0x9a5a48);
  const pale = new THREE.Color(0xa86c58);
  const spire = (u: number, v: number, y: number, h: number) => {
    const s = 1.1;
    extrude(g, rect(u - s, u + s, v - s, v + s), y, y + h * 0.35, STONE, 0.2, pale);
    const top = P(u, v);
    const base = rect(u - s, u + s, v - s, v + s);
    for (let i = 0; i < 4; i++) {
      const a = base[i];
      const b = base[(i + 1) % 4];
      const y1 = y + h * 0.35;
      for (const f of [
        [a, b],
        [b, a],
      ])
        g.face(
          [
            [f[0][0], y1, f[0][1]],
            [f[1][0], y1, f[1][1]],
            [top[0], y + h, top[1]],
            [top[0], y + h, top[1]],
          ],
          [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 1],
          ],
          [STONE, 0.2, h, 0],
          pale,
        );
    }
  };
  // [half width, near v, far v, top height, gable steps]
  const slabs: [number, number, number, number, number][] = [
    [18, 21, 38, 134, 4],
    [18.5, -7, 21, 194, 5],
    [18.5, -39, -7, 238, 6],
  ];
  const shift = -20; // slabs sit on the west half of the block, the banking hall on the east
  for (const [hw, v0, v1, top, steps] of slabs) {
    const rise = 6.5;
    const eave = top - steps * rise;
    extrude(g, rect(shift - hw, shift + hw, v0, v1), 0, eave, OFFICE, 0.42, red);
    for (let s = 1; s <= steps; s++) {
      const w = hw * (1 - s / (steps + 1.1));
      extrude(
        g,
        rect(shift - w, shift + w, v0, v1),
        eave + (s - 1) * rise,
        eave + s * rise,
        OFFICE,
        0.42,
        red,
      );
      const prev = hw * (1 - (s - 1) / (steps + 1.1));
      for (const v of [v0 + 1.5, v1 - 1.5])
        for (const k of [-1, 1]) spire(shift + k * (prev - 1.4), v, eave + (s - 1) * rise, 7.5);
    }
    for (const v of [v0 + 1.5, v1 - 1.5]) spire(shift, v, top, 11);
  }
  // Gabled banking hall.
  for (let s = 0; s < 4; s++)
    extrude(
      g,
      rect(4 + s * 3, 36 - s * 3, -37, 36),
      s * 9,
      s * 9 + 9 + (s === 3 ? 4 : 0),
      OFFICE,
      0.42,
      red,
    );
  const whole = rect(-39, 38, -39, 38);
  index.add(rect(shift - 18.5, shift + 18.5, -39, 38), -20, 238);
  index.add(rect(4, 36, -37, 36), -20, 40);
  return whole;
}

/** Williams Tower, 275 m, 7.7 km west: art-deco setbacks and the rotating beacon. */
function williams(scene: THREE.Object3D, facade: THREE.Material) {
  const [cx, cz] = L.williams;
  const g = new GeoBuf();
  const sq = (h: number): Pt[] => [
    [cx - h, cz - h],
    [cx + h, cz - h],
    [cx + h, cz + h],
    [cx - h, cz + h],
  ];
  const c = new THREE.Color(0x77828c);
  extrude(g, sq(30), 0, 40, GLASS, 0.3, c);
  extrude(g, sq(24), 40, 226, GLASS, 0.3, c);
  extrude(
    g,
    [
      [cx - 29, cz - 11],
      [cx + 29, cz - 11],
      [cx + 29, cz + 11],
      [cx - 29, cz + 11],
    ],
    40,
    205,
    GLASS,
    0.3,
    c,
  );
  extrude(
    g,
    [
      [cx - 11, cz - 29],
      [cx + 11, cz - 29],
      [cx + 11, cz + 29],
      [cx - 11, cz + 29],
    ],
    40,
    205,
    GLASS,
    0.3,
    c,
  );
  extrude(g, sq(20), 226, 248, GLASS, 0.3, c);
  extrude(g, sq(14), 248, 262, GLASS, 0.3, c);
  extrude(g, sq(8), 262, 275, GLASS, 0.3, c);
  scene.add(new THREE.Mesh(g.build(), facade));

  const beacon = new THREE.Group();
  beacon.position.set(cx, 279, cz);
  const beamMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: { ...U },
    vertexShader:
      'varying float vL; varying vec3 vN,vV; void main(){ vL=uv.y; vec4 p=modelViewMatrix*vec4(position,1.); vN=normalMatrix*normal; vV=-p.xyz; gl_Position=projectionMatrix*p; }',
    fragmentShader: `varying float vL; varying vec3 vN,vV; uniform float uRain;
      void main(){ float e=pow(abs(dot(normalize(vN),normalize(vV))),1.5); gl_FragColor=vec4(vec3(1.,.93,.78)*pow(vL,2.2)*e*(.38+.3*uRain),1.); }`,
  });
  // Cone apex (uv.y = 1) at the lamp.
  const cone = new THREE.ConeGeometry(60, 1700, 24, 1, true);
  cone.translate(0, -850, 0);
  cone.rotateZ(Math.PI / 2 + 0.02);
  for (const r of [0, Math.PI]) {
    const m = new THREE.Mesh(cone, beamMat);
    m.rotation.y = r;
    beacon.add(m);
  }
  const flare = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: glowTexture(),
      color: 0xffe8bd,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      transparent: true,
    }),
  );
  flare.scale.setScalar(130);
  beacon.add(flare);
  scene.add(beacon);
  return (t: number) => {
    beacon.rotation.y = -t * 0.55;
    // Bright pulse as the beam sweeps past the city.
    const face = Math.abs(Math.cos(beacon.rotation.y - 0.27));
    flare.scale.setScalar(70 + 300 * face ** 30);
  };
}

export function glowTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, 'rgba(255,255,255,1)');
  r.addColorStop(0.18, 'rgba(255,255,255,.55)');
  r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

/** Mecom Fountain: three stacked oval basins with a tall central plume, inside the Main / Montrose roundabout. */
function mecom(scene: THREE.Object3D, water: THREE.Material, index: BuildingIndex) {
  const [cx, cz] = L.mecom;
  const group = new THREE.Group();
  group.position.set(cx, 0, cz);
  group.rotation.y = 0.5;
  const stone = plain({ color: 0xcdbfa6, roughness: 0.75 });
  const basin = (rx: number, rz: number, y: number, wall: number) => {
    const outer = new THREE.Shape().absellipse(0, 0, rx, rz, 0, Math.PI * 2);
    outer.holes.push(new THREE.Path().absellipse(0, 0, rx - 0.7, rz - 0.7, 0, Math.PI * 2));
    const rim = new THREE.Mesh(
      new THREE.ExtrudeGeometry(outer, {
        depth: wall,
        bevelEnabled: true,
        bevelSize: 0.08,
        bevelThickness: 0.08,
        bevelSegments: 2,
        curveSegments: 40,
      }),
      stone,
    );
    rim.rotation.x = -Math.PI / 2;
    rim.position.y = y;
    rim.castShadow = rim.receiveShadow = true;
    const pool = new THREE.Mesh(
      new THREE.ShapeGeometry(
        new THREE.Shape().absellipse(0, 0, rx - 0.6, rz - 0.6, 0, Math.PI * 2),
        40,
      ),
      water,
    );
    pool.rotation.x = -Math.PI / 2;
    pool.position.y = y + wall - 0.28;
    group.add(rim, pool);
  };
  basin(19, 14.5, 0, 0.85);
  basin(11.5, 8.6, 0.35, 1.35);
  basin(5.4, 4.2, 1.1, 1.7);

  // Ballistic droplets: every point is one endlessly recycled drop.
  const N = 5200;
  const pos = new Float32Array(N * 3);
  const vel = new Float32Array(N * 4);
  for (let i = 0; i < N; i++) {
    const a = Math.random() * Math.PI * 2;
    if (i < N * 0.42) {
      const s = Math.random() * 0.75;
      pos.set([0, 2.7, 0], i * 3);
      vel.set([Math.cos(a) * s, 11.2 + Math.random() * 1.8, Math.sin(a) * s, Math.random()], i * 4);
    } else {
      const k = Math.floor(Math.random() * 28);
      const b = (k / 28) * Math.PI * 2;
      const inner = i % 2 === 0;
      const rx = inner ? 9.6 : 17;
      const rz = inner ? 7 : 12.8;
      pos.set([Math.cos(b) * rx, inner ? 1.6 : 0.8, Math.sin(b) * rz], i * 3);
      const v = inner ? 2.1 : 2.9;
      vel.set(
        [
          -Math.cos(b) * v + (Math.random() - 0.5) * 0.25,
          (inner ? 6.2 : 6.6) + Math.random() * 0.4,
          -Math.sin(b) * v * 0.8 + (Math.random() - 0.5) * 0.25,
          Math.random(),
        ],
        i * 4,
      );
    }
  }
  const pg = new THREE.BufferGeometry();
  pg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  pg.setAttribute('vel', new THREE.BufferAttribute(vel, 4));
  const spray = new THREE.Points(
    pg,
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: U,
      vertexShader: `attribute vec4 vel; uniform float uTime; varying float vA; varying vec3 vD;
        void main(){ float T=2.*vel.y/9.8+.05; float f=fract(uTime/T+vel.w); float t=f*T; vec3 p=position+vel.xyz*t; p.y-=4.9*t*t; p.xz+=vel.zx*.06*t*sin(vel.w*40.);
        vec4 m=modelViewMatrix*vec4(p,1.); vA=(1.-f*.65); vD=(modelMatrix*vec4(p,1.)).xyz-cameraPosition; gl_PointSize=clamp((90.+140.*f)/-m.z,1.2,14.); gl_Position=projectionMatrix*m; }`,
      fragmentShader: `varying float vA; varying vec3 vD; uniform vec3 uFogCol,uFogSun,uSun;
        void main(){ float r=length(gl_PointCoord-.5); if(r>.5) discard; float s=pow(max(dot(normalize(vD),uSun),0.),4.);
        gl_FragColor=vec4(uFogCol*1.5+uFogSun*(.25+s),vA*(1.-r*2.)*.5);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        }`,
    }),
  );
  spray.frustumCulled = false;
  group.add(spray);
  scene.add(group);
  index.add(circle(cx, cz, 19.2, 14.7, 24, -0.5), -20, 1.2);
  return spray;
}

function label(
  text: string,
  sub: string,
  w: number,
  h: number,
  bg: string,
  fg: string,
): THREE.Mesh {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = Math.round((1024 * h) / w);
  const g = c.getContext('2d')!;
  g.fillStyle = bg;
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = fg;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `600 ${c.height * 0.36}px "Barlow Condensed", sans-serif`;
  g.fillText(text, 512, c.height * 0.4, 960);
  g.font = `500 ${c.height * 0.17}px "Barlow Condensed", sans-serif`;
  g.fillText(sub, 512, c.height * 0.74, 900);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return new THREE.Mesh(new THREE.PlaneGeometry(w, h), plain({ map: t, roughness: 0.7 }));
}

/** Eleanor Tinsley Park: entry sign, sand volleyball court, and shade pavilion on the lawn. */
function tinsley(
  scene: THREE.Object3D,
  hf: HeightField,
  index: BuildingIndex,
  free: (x: number, z: number, r: number) => boolean,
) {
  const concrete = plain({ color: 0xb8b0a2, roughness: 0.9 });
  const steel = plain({ color: 0x4a4d4f, roughness: 0.5, metalness: 0.4 });
  // Find open lawn close to a wished-for spot.
  const spot = (x: number, z: number, r: number): Pt => {
    for (let k = 0; k < 160; k++) {
      const a = k * 2.4;
      const d = Math.sqrt(k) * 2.2;
      if (free(x + Math.cos(a) * d, z + Math.sin(a) * d, r))
        return [x + Math.cos(a) * d, z + Math.sin(a) * d];
    }
    return [x, z];
  };
  const [sx, sz] = spot(318, -396, 2.8);
  const sign = new THREE.Group();
  const face = label(
    'ELEANOR TINSLEY PARK',
    'BUFFALO BAYOU  ·  HOUSTON, TEXAS',
    4.6,
    1.15,
    '#2f3b34',
    '#efe7d3',
  );
  face.position.set(0, 1.15, 0.26);
  const back = face.clone();
  back.position.z = -0.26;
  back.rotation.y = Math.PI;
  const slab = new THREE.Mesh(new THREE.BoxGeometry(5.2, 1.9, 0.5), concrete);
  slab.position.y = 0.85;
  slab.castShadow = slab.receiveShadow = true;
  sign.add(slab, face, back);
  sign.position.set(sx, hf.at(sx, sz), sz);
  sign.rotation.y = -Math.PI / 2 + 0.35;
  scene.add(sign);
  index.add(circle(sx, sz, 1.4, 2.7, 10, 0.35), -20, 1.8);

  // Volleyball net on the mapped court.
  const net = new THREE.Group();
  for (const s of [-1, 1]) {
    const p = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.6, 8), steel);
    p.position.set(0, 1.3, s * 4.9);
    p.castShadow = true;
    net.add(p);
  }
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(9.8, 1, 60, 6),
    patch(new THREE.MeshStandardMaterial({ color: 0xe8e4d8, wireframe: true }), 'plain', {}),
  );
  mesh.rotation.y = Math.PI / 2;
  mesh.position.y = 1.95;
  net.add(mesh);
  net.position.set(418, hf.at(418, -334), -334);
  net.rotation.y = 0.35;
  scene.add(net);

  const [px, pz] = spot(268, -398, 6);
  const shade = new THREE.Group();
  for (const [x, z] of [
    [-4, -3],
    [4, -3],
    [4, 3],
    [-4, 3],
  ]) {
    const p = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 3.4, 10), steel);
    p.position.set(x, 1.7, z);
    p.castShadow = true;
    shade.add(p);
  }
  const roof = new THREE.Mesh(
    new THREE.ConeGeometry(7, 1.8, 4, 1),
    plain({ color: 0x6b4634, roughness: 0.8 }),
  );
  roof.rotation.y = Math.PI / 4;
  roof.scale.set(1, 1, 0.8);
  roof.position.y = 4.2;
  roof.castShadow = true;
  shade.add(roof);
  for (const x of [-2, 2]) {
    const t = new THREE.Mesh(new THREE.BoxGeometry(2, 0.12, 0.9), concrete);
    t.position.set(x, 0.75, 0);
    const b = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.75, 0.6), concrete);
    b.position.set(x, 0.37, 0);
    t.castShadow = true;
    shade.add(t, b);
  }
  shade.position.set(px, hf.at(px, pz), pz);
  shade.rotation.y = 0.3;
  scene.add(shade);
}

export function buildLandmarks(
  city: City,
  hf: HeightField,
  index: BuildingIndex,
  facade: THREE.Material,
  water: THREE.Material,
  scene: THREE.Object3D,
  free: (x: number, z: number, r: number) => boolean,
): (t: number, x: number, z: number) => void {
  const g = new GeoBuf();
  jpmorgan(g, city, index);
  wells(g, city, index);
  bankOfAmerica(g, index);
  const m = new THREE.Mesh(g.build(), facade);
  m.castShadow = m.receiveShadow = true;
  scene.add(m);
  const spin = williams(scene, facade);
  const spray = mecom(scene, water, index);
  tinsley(scene, hf, index, free);
  return (t, x, z) => {
    spin(t);
    spray.visible = Math.hypot(x - L.mecom[0], z - L.mecom[1]) < 900;
  };
}

/** Mapped buildings that the hand-built versions replace. */
export function reservedSites(city: City): (x: number, z: number) => boolean {
  const rings: Pt[][] = [];
  for (const [re, at] of [
    [/JPMorgan Chase Tower/i, L.jpmorgan],
    [/Wells Fargo Plaza/i, L.wells],
    [/TC Energy|Bank of America Center/i, L.bankOfAmerica],
  ] as [RegExp, Pt][])
    for (const b of find(city, re, at)) rings.push(b.ring);
  const spots: [Pt, number][] = [
    [L.williams, 90],
    [L.mecom, 22],
    [L.jpmorgan, 20],
    [L.wells, 22],
    [L.bankOfAmerica, 24],
  ];
  return (x, z) =>
    rings.some((r) => inRing(x, z, r)) ||
    spots.some(([p, r]) => Math.hypot(x - p[0], z - p[1]) < r);
}
