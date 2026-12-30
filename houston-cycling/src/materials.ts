/** Shared atmosphere uniforms and every surface shader. All are patches over MeshStandardMaterial. */
import * as THREE from 'three';

const az = THREE.MathUtils.degToRad(286);
const el = THREE.MathUtils.degToRad(12);
/** Low summer-evening sun in the west-north-west, behind the rider as they face Downtown. */
export const SUN_DIR = new THREE.Vector3(
  Math.sin(az) * Math.cos(el),
  Math.sin(el),
  -Math.cos(az) * Math.cos(el),
).normalize();

export const U = {
  uTime: { value: 0 },
  uSun: { value: SUN_DIR },
  uFogCol: { value: new THREE.Color() },
  uFogSun: { value: new THREE.Color() },
  uFogD: { value: 0.0002 },
  uZenith: { value: new THREE.Color() },
  uRain: { value: 0 },
  uWet: { value: 0 },
  uLit: { value: 0.2 },
  uFlash: { value: 0 },
  uRefl: { value: null as THREE.Texture | null },
  uReflM: { value: new THREE.Matrix4() },
  uReflOn: { value: 0 },
  uReflY: { value: 0 },
  uLod: { value: new THREE.Vector3(1e6, 0, 1e6) },
  uCover: { value: null as THREE.Texture | null },
  uCoverBox: { value: new THREE.Vector4() },
};

const COMMON = /* glsl */ `
uniform float uTime, uFogD, uRain, uWet, uLit, uFlash;
uniform vec3 uSun, uFogCol, uFogSun, uZenith;
float h21(vec2 p){ vec3 q=fract(vec3(p.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
float vn(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x),f.y); }
float fbm(vec2 p){ float a=.5,s=0.; for(int i=0;i<4;i++){ s+=a*vn(p); p=p*2.03+17.1; a*=.5; } return s; }
float nearRipple(vec3 w){ return 1.-smoothstep(12.,45.,length(w-cameraPosition)); }
vec3 haze(vec3 d){ float s=max(dot(d,uSun),0.); return uFogCol*(1.+uFlash*1.5)+uFogSun*(.4*pow(s,3.)+.6*pow(s,14.)); }
vec3 airlight(vec3 col, vec3 wp){ vec3 v=wp-cameraPosition; float d=length(v); float k=d*uFogD;
  float f=1.-exp(-k*k); f*=mix(1.,.72,clamp(wp.y/320.,0.,1.)); return mix(col,haze(v/max(d,.001)),f); }
`;

type Patch = {
  vertPars?: string;
  /** Runs before `transformed` is projected. */
  vert?: string;
  fragPars?: string;
  color?: string;
  rough?: string;
  metal?: string;
  normal?: string;
  emissive?: string;
  out?: string;
};

/** Adds world position, haze and custom snippets to a standard material. */
export function patch<T extends THREE.Material>(mat: T, key: string, p: Patch): T {
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, U);
    s.vertexShader = s.vertexShader
      .replace(
        '#include <common>',
        `#include <common>\nvarying vec3 vW;\nuniform vec3 uLod; uniform float uTime;\n${p.vertPars ?? ''}`,
      )
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${p.vert ?? ''}`)
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        { vec4 w_ = vec4(transformed,1.);
          #ifdef USE_INSTANCING
            w_ = instanceMatrix * w_;
          #endif
          vW = (modelMatrix * w_).xyz; }`,
      );
    s.fragmentShader = s.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\nvarying vec3 vW;\n${COMMON}\n${p.fragPars ?? ''}`,
      )
      .replace('#include <color_fragment>', `#include <color_fragment>\n${p.color ?? ''}`)
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>\n${p.rough ?? ''}`,
      )
      .replace(
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>\n${p.metal ?? ''}`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>\n${p.normal ?? ''}`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>\n${p.emissive ?? ''}`,
      )
      .replace(
        '#include <opaque_fragment>',
        `${p.out ?? ''}\noutgoingLight = airlight(outgoingLight, vW);\n#include <opaque_fragment>`,
      );
  };
  mat.customProgramCacheKey = () => key;
  return mat;
}

/** Plain lit material with haze. */
export const plain = (o: THREE.MeshStandardMaterialParameters) =>
  patch(new THREE.MeshStandardMaterial({ roughness: 0.8, ...o }), 'plain', {});

const REFL = /* glsl */ `
uniform sampler2D uRefl; uniform mat4 uReflM; uniform float uReflOn, uReflY;
vec3 mirror(vec3 wp, vec2 bump){ vec4 q=uReflM*vec4(wp.x,uReflY,wp.z,1.); vec2 uv=q.xy/q.w+bump; return texture2D(uRefl, clamp(uv,.002,.998)).rgb; }
`;

export function roadMaterial() {
  return patch(
    new THREE.MeshStandardMaterial({
      roughness: 0.92,
      metalness: 0,
      polygonOffset: true,
      polygonOffsetFactor: -1.5,
      polygonOffsetUnits: -2,
    }),
    'road',
    {
      vertPars: 'attribute vec4 aux; varying vec4 vA; varying vec2 vQ;',
      vert: 'vA = aux; vQ = uv;',
      fragPars: /* glsl */ `varying vec4 vA; varying vec2 vQ; float gPuddle; bool gSlick;
        ${REFL}
        float line(float x,float c,float w){ float f=fwidth(x); return 1.-smoothstep(w-f*.5,w+f,abs(x-c)); }
        float dash(float v,float on,float per){ float f=min(fwidth(v),per*.4); float m=mod(v,per); return smoothstep(0.,f,m)*(1.-smoothstep(on,on+f,m)); }`,
      color: /* glsl */ `
        int k = int(vA.x+.5); float u=vQ.x, v=vQ.y, hw=vA.y, mk=vA.z;
        float dist = length(vW-cameraPosition), nearF = 1.-smoothstep(40.,160.,dist);
        float big = fbm(vW.xz*.09), fine = vn(vW.xz*14.)*nearF+.5*(1.-nearF);
        gPuddle = 0.; gSlick = k<4 || k>=6 && k<10;
        vec3 asphalt = vec3(.105,.103,.102)*(.8+.42*big)*(.86+.28*fine);
        // tar-sealed cracks
        float cr = abs(vn(vW.xz*.33+7.)-.5); asphalt *= mix(1., .62, (1.-smoothstep(.0,.012,cr))*nearF);
        vec3 conc = vec3(.46,.44,.40)*(.82+.3*big)*(.93+.14*fine);
        vec3 white = vec3(.74,.73,.69), yellow = vec3(.80,.52,.08);
        vec3 c = asphalt; float wear = .55+.45*smoothstep(.25,.6,fbm(vW.xz*1.7));
        if(k<=1 || k==7){
          if(k==7) c = mix(conc*.72, asphalt, .25);
          float tracks = .5+.5*cos((u/1.7)*3.14159); c *= mix(1.,.93,tracks);
          float lanes = floor(vA.w+.5), lw = hw*2./lanes; float m=0.;
          float e = abs(u)-hw; m = max(m, line(e,-.35,.07)*step(2.,lanes));
          float cell = (u+hw)/lw; float nearest = floor(cell+.5);
          float inner = step(.5,nearest)*step(nearest,lanes-.5);
          float lx = (cell-nearest)*lw;
          bool centre = k==0 && abs(nearest-lanes*.5)<.6 && mod(lanes,2.)<.5;
          if(centre || (k==0 && mod(lanes,2.)>.5 && abs(u)<.4)){
            float cx = centre ? lx : u; float yl = max(line(cx,-.13,.055),line(cx,.13,.055));
            c = mix(c, yellow, yl*wear*mk);
          } else if(k!=0 || mod(lanes,2.)<.5) m = max(m, line(lx,0.,.06)*inner*dash(v,3.,12.));
          c = mix(c, white, m*wear*mk);
        } else if(k==4){
          c = conc*1.06; c *= 1.-.22*line(mod(v,4.),2.,.02)*nearF;
          c = mix(c, yellow, line(u,0.,.05)*dash(v,1.,3.)*wear*(1.-smoothstep(60.,140.,dist)));
          c = mix(c, white, line(abs(u),hw-.12,.035)*.55*wear*nearF);
        } else if(k==5){ c = conc; c *= 1.-.2*line(mod(v,2.),1.,.015)*nearF; }
        else if(k==6){
          float bar = smoothstep(.45,.55,fract(v/1.2)); c = mix(asphalt, white, bar*wear*(1.-smoothstep(120.,260.,dist)));
        } else if(k==8){ vec2 b=vW.xz*1.1; float g=max(line(fract(b.x),.5,.02),line(fract(b.y),.5,.02))*nearF; c = vec3(.42,.33,.27)*(.85+.3*h21(floor(b)))*(1.-.25*g); }
        else if(k==9){ c = conc*.8; float r=line(abs(u),.72,.045); c = mix(c, vec3(.30,.29,.28), r); }
        else if(k==10){ c = conc*1.02; float j=max(line(mod(v,1.8),.9,.012), 0.); c *= 1.-.25*j*nearF; if(u<.16) c*=1.08; }
        else if(k==11){ c = vec3(.50,.48,.45)*(.78+.34*fbm(vec2(vQ.x*.35,vQ.y*1.3)+vW.xz*.05)); c *= 1.-.3*smoothstep(.45,.75,vn(vec2(vQ.x*1.6+vW.x*.2,vQ.y*.12))) ; }
        else if(k==12){
          float hgt = vQ.y - vA.y; float bars = line(mod(vQ.x,.14),.07,.012); float posts=line(mod(vQ.x,2.4),1.2,.035);
          float railT = max(line(hgt,1.2,.035), line(hgt,.12,.02));
          float a = max(max(bars*step(.12,hgt),posts),railT);
          if(dist>70.) a = max(railT, max(posts,.42*step(h21(floor(gl_FragCoord.xy)),.42)*2.4)); if(a<.5) discard; c = vec3(.07,.075,.08); }
        if(k!=11 && k!=12){
          gPuddle = uWet*smoothstep(.50,.62,fbm(vW.xz*.16+3.)); if(!gSlick) gPuddle*=.45;
          c *= mix(1.,.52,uWet);
        }
        diffuseColor.rgb = c;`,
      rough: `roughnessFactor = mix(roughnessFactor, mix(.42,.05,gPuddle), uWet);`,
      normal: /* glsl */ `
        vec2 ripple = vec2(0.);
        if(uWet>.01){
          vec2 q=vW.xz*2.6; vec2 id=floor(q); vec2 f=fract(q)-.5; float t=fract(uTime*1.3+h21(id)*7.); float r=length(f-(vec2(h21(id+3.),h21(id+9.))-.5)*.5);
          float w=sin((r-t*.5)*46.)*exp(-abs(r-t*.5)*22.)*(1.-t); ripple = normalize(f+.001)*w*uRain*nearRipple(vW);
          normal = normalize(normal + (viewMatrix*vec4(ripple.x,0.,ripple.y,0.)).xyz*.35*(.3+gPuddle));
        }`,
      out: /* glsl */ `
        if(uWet>.01 && uReflOn>.5 && gSlick && abs(vW.y-uReflY)<.5){
          vec3 vd=normalize(cameraPosition-vW); float fr=.035+.965*pow(1.-clamp(vd.y,0.,1.),4.);
          vec2 b=(vec2(vn(vW.xz*3.+uTime*.6),vn(vW.zx*3.-uTime*.6))-.5)*mix(.03,.006,gPuddle)+ripple*.02;
          vec3 m=mirror(vW,b);
          if(gPuddle<.9) m=mix((m+mirror(vW,b+vec2(0.,.02))+mirror(vW,b-vec2(0.,.02))+mirror(vW,b+vec2(0.,.045)))*.25,m,gPuddle);
          outgoingLight = mix(outgoingLight, m, clamp(fr*uWet*mix(.55,1.,gPuddle),0.,.92));
        }`,
    },
  );
}
export function facadeMaterial(instanced: boolean) {
  const mat = new THREE.MeshStandardMaterial({
    roughness: 0.88,
    metalness: 0,
    vertexColors: !instanced,
    side: THREE.FrontSide,
  });
  return patch(mat, instanced ? 'facadeI' : 'facade', {
    vertPars: 'attribute vec4 aux; varying vec4 vA; varying vec2 vQ; varying float vRoof;',
    // aux = kind, seed, height, flag(0 wall, 1 flat roof, 2 pitched roof)
    vert: instanced
      ? `vec3 sc = vec3(length(instanceMatrix[0].xyz),length(instanceMatrix[1].xyz),length(instanceMatrix[2].xyz));
         vA = vec4(aux.x, floor(fract(instanceMatrix[3].x*.137+instanceMatrix[3].z*.071)*997.)/997., sc.y, aux.w); vRoof=aux.w;
         vQ = vec2(uv.x*(aux.y>.5?sc.z:sc.x), uv.y*sc.y);`
      : 'vA = aux; vQ = uv; vRoof = aux.w;',
    fragPars: /* glsl */ `varying vec4 vA; varying vec2 vQ; varying float vRoof; float gGlass, gLit, gMetal;
      float box(vec2 p, vec2 h, vec2 f){ vec2 d=smoothstep(h+f,h-f,abs(p)); return d.x*d.y; }`,
    color: /* glsl */ `
      int k=int(vA.x+.5); float sd=floor(vA.y*997.+.5)/997.; gGlass=0.; gLit=0.; gMetal=0.; vec3 c=diffuseColor.rgb;
      float dist=length(vW-cameraPosition);
      if(vRoof>.5){
        float n=fbm(vW.xz*.4);
        if(vRoof>1.5){ vec3 sh = mix(vec3(.17,.145,.125), vec3(.24,.23,.225), h21(vec2(sd,4.))); c = sh*(.75+.5*vn(vW.xz*3.)*(1.-smoothstep(30.,120.,dist))+.2*n); }
        else c = mix(vec3(.40,.385,.36), vec3(.24,.235,.23), step(.55,sd))*(.75+.45*n);
      } else {
        vec2 fl, wn; float ground=0., cut=.0; // fl = bay, floor size; wn = window half size
        if(k==0){ fl=vec2(3.3,2.9); wn=vec2(.55,.68); }
        else if(k==1){ fl=vec2(4.2,3.9); wn=vec2(1.25,.95); ground=1.; }
        else if(k==2){ fl=vec2(3.4,3.15); wn=vec2(1.0,.85); }
        else if(k==3){ fl=vec2(3.0,3.9); wn=mix(vec2(1.0,1.1),vec2(1.55,1.0),step(.5,sd)); ground=1.; }
        else if(k==4){ fl=vec2(1.6,4.0); wn=vec2(.75,1.62); ground=1.; }
        else if(k==5){ fl=vec2(8.,3.3); wn=vec2(3.7,.75); }
        else if(k==8){ fl=vec2(1.52,3.95); wn=vec2(.52,1.75); ground=1.; }
        else { fl=vec2(9.,6.); wn=vec2(0.); }
        vec2 q=vQ/fl; vec2 id=floor(q); vec2 p=(fract(q)-.5)*fl; vec2 f=max(fwidth(vQ),vec2(.012));
        if(k==0) c*=.93+.07*smoothstep(.0,.25,abs(fract(vQ.y/.19)-.5))*(1.-smoothstep(12.,40.,dist));
        if(k==1||k==2){ float br=smoothstep(.42,.5,abs(fract(vQ.y/.09)-.5)); c*=1.-.14*br*(1.-smoothstep(5.,18.,dist)); }
        if(k==6) c*=.9+.1*sin(vQ.x*16.)*(1.-smoothstep(15.,60.,dist));
        c*=.86+.22*fbm(vQ*.13+sd*40.);
        c*=mix(.72,1.,smoothstep(0.,1.4,vQ.y)); // splash-back grime
        float top = vA.z - vQ.y;
        float w = box(p,wn,f*.75)*step(fl.y*.35,top);
        // past the resolvable distance use the average coverage instead of shimmering
        float cover=(wn.x*wn.y*4.)/(fl.x*fl.y); w=mix(w,cover,smoothstep(.28,.6,max(f.x/fl.x,f.y/fl.y)));
        if(ground>.5 && vQ.y<4.6 && k!=0){ vec2 sp=vec2((fract(vQ.x/4.6)-.5)*4.6, vQ.y-2.05); w=box(sp,vec2(2.05,1.75),f); id=vec2(floor(vQ.x/4.6),-3.); }
        if(k==5){ c=mix(c, vec3(.035), w*.92); w=0.; gLit=step(.8,h21(id+sd))*.12*box(p,wn,f); }
        if(k==0 && h21(id+sd*91.)<.3) w=0.;
        float r=h21(id*vec2(1.,1.)+floor(sd*977.)); float flr=h21(vec2(id.y,sd*511.));
        gGlass=w;
        vec2 wq=p/max(wn,vec2(.1)); if(ground>.5 && vQ.y<4.6 && k!=0) wq=vec2((fract(vQ.x/4.6)-.5)*2.2,(vQ.y-2.05)/1.75);
        float near_=1.-smoothstep(35.,110.,dist);
        // frames, a centre mullion and uneven interiors keep close-up windows from looking like flat cards
        float mull = (k==4||k==8)?0.:near_*max(1.-smoothstep(.02,.05,abs(wq.x)), smoothstep(.90,.95,max(abs(wq.x),abs(wq.y))));
        w*=1.-.8*mull;
        float room=mix(1., (.35+.65*smoothstep(-1.,1.,wq.y))*(.55+.75*vn(id*3.7+wq*vec2(1.6,1.1)+sd*50.)), near_);
        gLit=max(gLit, room*w*step(1.-uLit*mix(.2,1.8,flr), r)*(.45+.55*h21(id+5.)));
        bool curtain = k==4||k==8;
        // Coated glass: mostly a tinted mirror of the sky. Ordinary windows are darker.
        vec3 glass = k==8 ? vec3(.30,.47,.40) : k==4 ? (sd>.72 ? vec3(.50,.41,.29) : sd>.4 ? vec3(.33,.42,.50) : vec3(.40,.45,.48)) : vec3(.19,.215,.24);
        if(curtain) c*=.62;
        c=mix(c, glass*(.82+.3*r), w);
        gMetal=w*(curtain?.94:.75);
      }
      c*=mix(1.,.78,uWet); diffuseColor.rgb=c;`,
    rough: 'roughnessFactor = mix(mix(roughnessFactor,.55,uWet), .09, gGlass);',
    metal: 'metalnessFactor = gMetal;',
    normal: /* glsl */ `if(gGlass>.5){ // slightly uneven panes break up the reflection
        vec2 pid=floor(vQ/vec2(1.6,4.)); normal=normalize(normal+(vec3(h21(pid+vA.y),h21(pid+7.),h21(pid+3.))-.5)*.035); }`,
    emissive: /* glsl */ `totalEmissiveRadiance += gLit*mix(vec3(1.,.55,.20),vec3(.95,.74,.48),h21(floor(vQ/vec2(7.,4.))))*.8;`,
    out: '',
  });
}

export function terrainMaterial() {
  return patch(new THREE.MeshStandardMaterial({ roughness: 0.97, metalness: 0 }), 'terrain', {
    fragPars: 'uniform sampler2D uCover; uniform vec4 uCoverBox;',
    color: /* glsl */ `
      vec2 cu=(vW.xz-uCoverBox.xy)/uCoverBox.zw; vec3 cov = texture2D(uCover, vec2(cu.x,1.-cu.y)).rgb;
      if(cu.x<0.||cu.y<0.||cu.x>1.||cu.y>1.) cov=vec3(.75,.0,.0);
      float dist=length(vW-cameraPosition), nf=1.-smoothstep(25.,130.,dist);
      float n1=fbm(vW.xz*.045), n2=vn(vW.xz*2.3), n3=vn(vW.xz*19.);
      float edge=(n2-.5)*.35*nf;
      vec3 grass=mix(vec3(.105,.155,.035),vec3(.215,.215,.065),smoothstep(.3,.75,n1));
      grass*=mix(1.,.66+.42*n2+.36*n3,nf); grass=mix(grass,vec3(.27,.21,.12),smoothstep(.62,.78,fbm(vW.xz*.21))*.35);
      vec3 pave=vec3(.36,.345,.32)*(.78+.4*n1)*mix(1.,.9+.2*n3,nf);
      vec2 jt=abs(fract(vW.xz/3.)-.5); pave*=1.-.12*step(.494,max(jt.x,jt.y))*nf;
      vec3 lot=vec3(.125,.123,.12)*(.8+.45*n1)*mix(1.,.88+.24*n3,nf);
      vec3 sand=vec3(.62,.51,.35)*mix(1.,.85+.3*n3,nf);
      vec3 c=mix(pave,lot,smoothstep(.4,.6,cov.g+edge));
      c=mix(c,grass,smoothstep(.4,.6,cov.r+edge)); c=mix(c,sand,smoothstep(.4,.6,cov.b+edge));
      // bayou banks: mud near the waterline
      float mud=smoothstep(-5.2,-6.9,vW.y+n2*.7); c=mix(c,vec3(.20,.145,.09)*(.7+.5*n2),mud);
      c*=mix(1.,.62,uWet); diffuseColor.rgb=c;`,
    rough: 'roughnessFactor=mix(roughnessFactor,.6,uWet);',
  });
}

/** Leaf cards. `hideNear` drops instances that the detailed ring of trees replaces. */
export function foliageMaterial(map: THREE.Texture, hideNear: boolean) {
  const m = new THREE.MeshStandardMaterial({
    map,
    alphaTest: 0.42,
    side: THREE.DoubleSide,
    roughness: 0.85,
    metalness: 0,
  });
  return patch(m, hideNear ? 'leafFar' : 'leafNear', {
    vertPars: 'attribute vec4 aux; varying float vAO; varying vec3 vTint;',
    vert: /* glsl */ `vAO=aux.x; vec3 o_=instanceMatrix[3].xyz; float h_=fract(o_.x*.173+o_.z*.291);
      vTint=mix(vec3(.82,.95,.62),vec3(1.1,1.04,.72),h_);
      transformed.xz += (aux.x)*vec2(sin(uTime*1.1+o_.x+position.y*3.),cos(uTime*.9+o_.z+position.x*3.))*.012;
      ${hideNear ? 'if(distance(o_.xz,uLod.xz)<uLod.y) transformed=vec3(0.);' : ''}`,
    fragPars: 'varying float vAO; varying vec3 vTint;',
    color: 'diffuseColor.rgb*=vTint*mix(.28,1.12,vAO)*mix(1.,.7,uWet);',
    // Cheap translucency: leaves glow when the sun is behind them.
    emissive: `{ vec3 v_=normalize(vW-cameraPosition); float t_=pow(max(dot(v_,uSun),0.),3.); totalEmissiveRadiance+=diffuseColor.rgb*vec3(1.,.8,.35)*t_*vAO*.45*(1.-uRain); }`,
    // Two-sided cards must not flip their puffy normals.
    normal: 'normal = normalize(vNormal);',
  });
}
export function barkMaterial(hideNear: boolean) {
  return patch(
    new THREE.MeshStandardMaterial({ color: 0x5b4a3a, roughness: 0.95 }),
    hideNear ? 'barkFar' : 'barkNear',
    {
      vert: hideNear
        ? 'if(distance(instanceMatrix[3].xz,uLod.xz)<uLod.y) transformed=vec3(0.);'
        : '',
      color: 'diffuseColor.rgb*=.7+.6*vn(vec2(vW.x*6.+vW.z*6.,vW.y*1.6));',
    },
  );
}

export function waterMaterial() {
  return patch(
    new THREE.MeshStandardMaterial({ color: 0x2f2a1a, roughness: 0.09, metalness: 0 }),
    'water',
    {
      fragPars: REFL + 'vec2 gB;',
      normal: /* glsl */ `{ float n_=1.-smoothstep(60.,500.,length(vW-cameraPosition)); vec2 q=vW.xz*.55; float t=uTime*.35;
      gB=vec2(vn(q+t)-vn(q*1.7-t*1.3), vn(q.yx+t*.8+9.)-vn(q.yx*1.9-t+4.))*.5; gB+=uRain*(vec2(vn(vW.xz*7.+uTime*6.),vn(vW.zx*7.-uTime*6.))-.5)*.5*(1.-smoothstep(10.,70.,length(vW-cameraPosition)));
      vec3 wn=normalize(vec3(gB.x*.16*n_,1.,gB.y*.16*n_)); normal=normalize((viewMatrix*vec4(wn,0.)).xyz); }`,
      out: /* glsl */ `{ vec3 vd=normalize(cameraPosition-vW); float fr=.03+.97*pow(1.-clamp(vd.y,0.,1.),4.5);
      if(uReflOn>.5 && uReflY<-.3) outgoingLight=mix(outgoingLight, mirror(vW,gB*.035)*vec3(.92,.86,.74), clamp(fr*1.15+.12,0.,.9)); }`,
    },
  );
}

export function skyMaterial() {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    uniforms: U,
    vertexShader:
      'varying vec3 vD; void main(){ vD=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: /* glsl */ `varying vec3 vD; ${COMMON}
      void main(){ vec3 d=normalize(vD); float y=max(d.y,0.); vec3 hz=haze(d);
        vec3 c=mix(uZenith,hz,exp(-y*4.2)); float s=max(dot(d,uSun),0.);
        float clear=1.-uRain; c+=uFogSun*.35*pow(s,5.)*clear;
        // towering Gulf cumulus low on the horizon plus thin high cloud
        vec2 p=d.xz/(d.y+.14); float cu=fbm(p*1.15+vec2(uTime*.004,3.)); float th=mix(.53,.30,uRain);
        float m=smoothstep(th,th+.2,cu)*smoothstep(.015,.14,d.y); float lit=smoothstep(.0,.35,cu-fbm(p*1.15+uSun.xz*.22+vec2(uTime*.004,3.))+.14);
        vec3 cl=mix(mix(uFogCol*.62,uZenith,.35),uFogCol*1.05+uFogSun*(.42+.6*pow(s,3.)),lit); cl=mix(cl,uFogCol*(.55+.35*cu)*(1.+uFlash*4.),uRain);
        c=mix(c,cl,m*mix(.82,.95,uRain));
        c+=vec3(1.,.72,.42)*(smoothstep(.99985,.99993,s)*28.+pow(s,900.)*3.)*clear*(1.-m*.7);
        c=mix(c,hz*.75,smoothstep(0.,-.12,d.y)); gl_FragColor=vec4(c,1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}
