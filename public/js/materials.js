// Tissue shading. Geometry carries _bake = (ambient occlusion, fold depth, curvature).
// The fine surface grain, the small vessels and the cerebellar folds are procedural: they add
// realism but are not measured anatomy.
//
// One hand-written shader covers every structure. The lights are fixed to the viewer, so their directions are
// constants, and the room reflection is a simple gradient. It costs a third of a physically based material.
import * as THREE from 'three';

// A small tiling block of random values; sampling it is far cheaper than hashing in the shader.
const N = 32, data = new Uint8Array(N ** 3);
for (let i = 0, s = 7; i < data.length; i++) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; data[i] = s >>> 24; }
const noiseTex = new THREE.Data3DTexture(data, N, N, N);
Object.assign(noiseTex, { format: THREE.RedFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, wrapR: THREE.RepeatWrapping, unpackAlignment: 1, needsUpdate: true });

export const AMBER = new THREE.Color('#F2A33A');
// Shared by every part.
export const PULSE = { value: 0 }; // brief glow when a part is chosen
export const CLIP = { value: new THREE.Vector4(0, 0, 0, 0) }, CLIP_ON = { value: 0 }; // cut plane
const NOISE = { value: noiseTex }, AMBER_U = { value: AMBER };

// Patterns that vary slowly are worked out per vertex; only the finest detail is looked up per pixel.
const VERTEX = /* glsl */ `
precision highp sampler3D;
attribute vec4 _bake;
uniform sampler3D uNoise; uniform float uKind;
varying vec3 vBake, vObj, vN, vV, vWarp, vMot;
float vn(vec3 p){ vec3 i = floor(p), f = p - i; return textureLod(uNoise, (i + f*f*(3.-2.*f) + .5) / 32., 0.).r; }
float fbm(vec3 p){ return .5*vn(p) + .25*vn(p*2.03+7.1) + .125*vn(p*4.1+3.7); }
void main(){
  vWarp = vec3(0.); vMot = vec3(.45);
  if (uKind < 2.5) {
    vMot = vec3(fbm(position*26.), fbm(position*9. + 4.), .5);
    if (uKind < .5) { vWarp = vec3(vn(position*12.), vn(position*12.+9.), vn(position*12.+17.)) - .5; vMot.z = vn(position*5.+2.); }
    else if (uKind > 1.5) vMot.z = fbm(position*11.);
  }
  vBake = _bake.xyz; vObj = position; vN = normalMatrix * normal;
  vec4 mv = modelViewMatrix * vec4(position, 1.); vV = -mv.xyz;
  gl_Position = projectionMatrix * mv;
}`;

const FRAGMENT = /* glsl */ `
precision highp sampler3D;
varying vec3 vBake, vObj, vN, vV, vWarp, vMot;
uniform sampler3D uNoise;
uniform vec4 uClip;
uniform vec3 uCrown, uGroove, uTint, uAmber;
uniform float uKind, uTintAmt, uSel, uHover, uDim, uLift, uFade, uPulse, uClipOn;

float vn(vec3 p){ vec3 i = floor(p), f = p - i; return textureLod(uNoise, (i + f*f*(3.-2.*f) + .5) / 32., 0.).r; }
float fbm(vec3 p){ return .5*vn(p) + .25*vn(p*2.03+7.1) + .125*vn(p*4.1+3.7); }
float ridge(vec3 p){ return 1. - abs(2.*vn(p) - 1.); }
// Cerebellar folds run across the brain, stacked around the cerebellum's core.
float folia(vec3 p){
  vec2 c = p.yz - vec2(-.335,.355);
  float f = atan(c.x,c.y)*118. + 130.*p.x*p.x + 6.5*(vMot.z-.45) + length(c)*18., s = abs(sin(f*.5)), big = abs(sin(f*.0715 + 1.));
  return sqrt(s) * mix(.55, 1., smoothstep(0., .22, big));
}
float ggx(float nh, float a2){ float d = nh*nh*(a2 - 1.) + 1.; return a2 / (d*d); }

// Lamps in view space: key over the left shoulder, soft fill from the right, warm rim from behind.
const vec3 KEY = vec3(-.482,.701,.526), FILL = vec3(.873,-.154,.462), RIM = vec3(.320,.440,-.839);
const vec3 KEY_C = vec3(1.,.880,.760), FILL_C = vec3(.624,.783,.716), RIM_C = vec3(1.,.768,.624);

void main(){
  float edge = 1.;
  #ifdef CAN_DISCARD
    if (uClipOn > .5 && dot(vObj, uClip.xyz) + uClip.w < 0.) discard;
    if (uFade < 1.) { float g = .45*vn(vObj*24.) + .55*vn(vObj*120.), gone = uFade*1.16 - .08; if (g > gone) discard; edge = smoothstep(0., .09, gone - g); }
  #endif
  bool cortex = uKind < .5, cereb = uKind > 1.5 && uKind < 2.5, fluid = uKind > 3.5;
  float ao = mix(vBake.x, .72 + .28*vBake.x, uLift), depth = vBake.y*(1. - .6*uLift), curv = vBake.z; // uLift: a buried part shown on its own
  float fw = length(fwidth(vObj)), fine = (1. - smoothstep(.002, .010, fw)) * step(1., uFade), hgt = 0.; // no fine grain while dissolving

  // ---- color
  vec3 c = mix(uCrown, uGroove, smoothstep(.02, .75, depth)*.85);
  if (cereb) {
    float fol = folia(vObj), fade = 1. - smoothstep(.004, .016, fw);
    c = mix(c, uGroove, (1. - fol)*.75*fade);
    hgt = fol*.0034*fade;
  } else if (cortex) {
    c = mix(c, uGroove, (1. - smoothstep(.30, .52, curv))*.28);
  }
  if (uKind < 2.5) {
    c *= .93 + .16*vMot.x;
    c = mix(c, c*vec3(1.04,.9,.87), smoothstep(.42,.72, vMot.y));
  }
  if (cortex) {
    if (fine > .01) {
      vec3 wp = vObj*9.5 + 1.6*vWarp;
      float ves = smoothstep(.94,.99, ridge(wp))*smoothstep(.35,.6, vMot.z), ves2 = smoothstep(.95,.995, ridge(wp*2.6+5.))*.55;
      c = mix(c, vec3(.36,.07,.075), max(ves, ves2)*.62*fine);
      hgt = (.5*vn(vObj*70.) + .28*vn(vObj*150.+7.))*.0023*fine;
    }
  } else if (!fluid && !cereb && fine > .01) hgt = vn(vObj*70.)*.0008*fine;
  c = mix(c, uTint*(.62 + .5*dot(c, vec3(.333))), uTintAmt);
  c = mix(c, uAmber*(.55 + .6*dot(c, vec3(.333))), uSel*.82);
  c = mix(c, c*1.25 + .03, uHover);
  c = mix(c, vec3(dot(c, vec3(.333)))*vec3(.80,.81,.78), uDim*.42);
  if (!gl_FrontFacing) { c = vec3(.84,.74,.62); ao = .75; } // inside of a spread-out piece
  c = mix(vec3(1.,.82,.6), c, edge) + uAmber*uPulse*uSel*.35;

  // ---- surface direction, with bumps
  vec3 n = normalize(vN); if (!gl_FrontFacing) n = -n;
  vec3 px = dFdx(-vV), py = dFdy(-vV), r1 = cross(py, n), r2 = cross(n, px);
  float det = dot(px, r1)*(gl_FrontFacing ? 1. : -1.);
  n = normalize(abs(det)*n - sign(det)*(dFdx(hgt)*r1 + dFdy(hgt)*r2));
  vec3 v = normalize(vV), nw = (vec4(n,0.)*viewMatrix).xyz, rw = (vec4(reflect(-v, n),0.)*viewMatrix).xyz;
  float nv = clamp(dot(n, v), 0., 1.), k = max(dot(n, KEY), 0.), f = max(dot(n, FILL), 0.), m = max(dot(n, RIM), 0.);

  // ---- light. Bounces inside a groove turn redder instead of plain black.
  vec3 a = pow(vec3(ao), vec3(.75,1.2,1.25));
  vec3 direct = (KEY_C*(k*.732) + FILL_C*(f*.175) + RIM_C*(m*.414)) * mix(vec3(1.), a, .72);
  vec3 ambient = mix(vec3(.150,.140,.130), vec3(.500,.490,.470), nw.y*.5 + .5) * a;
  vec3 col = c*(direct + ambient);
  float g1 = fluid ? .0016 : .0053, g2 = fluid ? .0016 : .0625;
  float nhk = max(dot(n, normalize(KEY + v)), 0.), nhr = max(dot(n, normalize(RIM + v)), 0.), fres = pow(1. - nv, 5.);
  float shine = smoothstep(.2, .85, ao);
  col += KEY_C*(k*(.0044*ggx(nhk, g1) + .0073*ggx(nhk, g2))*shine) + RIM_C*(m*(.0025*ggx(nhr, g1) + .0041*ggx(nhr, g2))*(1. + 6.*fres)*shine);
  col += (.04 + .6*fres)*mix(.12, .62, smoothstep(-.1, .9, rw.y))*ao*ao; // room reflection
  col += c*vec3(.34,.10,.07)*pow(1. - nv, 2.5)*ao; // stand-in for light scattering under the surface
  col += uAmber*uSel*pow(1. - nv, 3.)*(.35 + uPulse);
  gl_FragColor = vec4(col, 1.);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const GHOST_VERTEX = /* glsl */ `
varying float vRim; varying vec3 vObj;
void main(){
  vObj = position; vec4 mv = modelViewMatrix * vec4(position, 1.);
  vRim = 1. - abs(dot(normalize(normalMatrix * normal), normalize(-mv.xyz)));
  gl_Position = projectionMatrix * mv;
}`;
// See-through parts overlap many layers deep. Pixels that face the viewer add almost nothing, so they are dropped.
const GHOST_FRAGMENT = /* glsl */ `
uniform float uHover, uTintAmt, uVeil, uClipOn; uniform vec3 uTint; uniform vec4 uClip; varying float vRim; varying vec3 vObj;
void main(){
  if (uClipOn > .5 && dot(vObj, uClip.xyz) + uClip.w < 0.) discard;
  float a = .33*pow(clamp(vRim, 0., 1.), 2.1) + uHover*.12;
  if (a < .016) discard;
  gl_FragColor = vec4(mix(vec3(.62,.68,.64), uTint, uTintAmt*.8), a*uVeil);
  #include <colorspace_fragment>
}`;

const KIND = { cortex: 0, deep: 1, cerebellum: 2, white: 3, fluid: 4 };
// solid: opaque. melt: can discard pixels (dissolving or cut). The two-sided versions are for spread-out pieces.
// All variants exist from the start, so switching never compiles anything.
export function makeMaterials(kind) {
  const uniforms = {
    uKind: { value: KIND[kind] }, uCrown: { value: new THREE.Color() }, uGroove: { value: new THREE.Color() }, uTint: { value: new THREE.Color('#ffffff') },
    uTintAmt: { value: 0 }, uSel: { value: 0 }, uHover: { value: 0 }, uDim: { value: 0 }, uLift: { value: 0 }, uFade: { value: 1 }, uVeil: { value: 0 },
    uPulse: PULSE, uNoise: NOISE, uAmber: AMBER_U, uClip: CLIP, uClipOn: CLIP_ON,
  };
  const make = (discard, side) => new THREE.ShaderMaterial({ uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT, defines: discard ? { CAN_DISCARD: 1 } : {}, side });
  return {
    uniforms, solid: make(false, THREE.FrontSide), melt: make(true, THREE.FrontSide), solid2: make(false, THREE.DoubleSide), melt2: make(true, THREE.DoubleSide),
    ghost: new THREE.ShaderMaterial({ uniforms, vertexShader: GHOST_VERTEX, fragmentShader: GHOST_FRAGMENT, transparent: true, depthWrite: false, toneMapped: false }),
  };
}

// Studio sweep behind the brain: a lit wall, then a floor that falls into shade. Dithered to hide banding.
export function makeBackdrop() {
  const uniforms = { uScale: { value: 1 } }, g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    uniforms, depthWrite: false, toneMapped: false,
    vertexShader: 'varying float vY; void main(){ vY = .5 - position.y*.5; gl_Position = vec4(position.xy, 1., 1.); }',
    fragmentShader: /* glsl */ `
      varying float vY; uniform float uScale;
      void main(){
        float t = vY/uScale;
        vec3 c = mix(vec3(.161,.302,.259), vec3(.208,.376,.310), smoothstep(0.,.40,t));
        c = mix(c, vec3(.184,.333,.282), smoothstep(.40,.58,t)); c = mix(c, vec3(.122,.247,.216), smoothstep(.58,.80,t)); c = mix(c, vec3(.078,.173,.153), smoothstep(.80,1.02,t));
        c += (fract(52.9829*fract(dot(gl_FragCoord.xy, vec2(.06711,.00584)))) - .5)/200.;
        gl_FragColor = vec4(c, 1.);
      }`,
  }));
  mesh.frustumCulled = false; mesh.renderOrder = 5; mesh.raycast = () => {};
  return { mesh, uniforms };
}

// Natural colors per structure: [crown, groove].
export const NATURAL = {
  cortex: ['#E8B09E', '#8A3A35'], cerebellum: ['#DA9885', '#7C3631'], deep: ['#D7A592', '#A0685A'],
  white: ['#EFE0CF', '#D9C0AA'], fluid: ['#8FB9C9', '#6C9CB0'], stem: ['#E9D0BC', '#C29B85'], nigra: ['#6B4A3E', '#4A2F28'], wall: ['#E8D3C0', '#C9A892'],
};
export const familyOf = (region) => ({
  'corpus-callosum': 'white', 'cerebellar-white-matter': 'white', 'lateral-ventricle': 'fluid', 'third-ventricle': 'fluid', 'fourth-ventricle': 'fluid',
  midbrain: 'stem', pons: 'stem', medulla: 'stem', 'ventral-dc': 'stem', cerebellum: 'cerebellum', 'medial-wall': 'wall', 'substantia-nigra': 'nigra', 'optic-chiasm': 'white',
}[region]);
