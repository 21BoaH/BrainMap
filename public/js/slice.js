// Cut views. The cut face is drawn once into a texture, looking straight at the plane, and redrawn only when the cut
// moves or the selection changes. Turning the brain then costs one textured rectangle.
// Inside a closed surface, a ray meets one more back face than front faces. Counting them in the stencil (back adds,
// front subtracts) marks the cross-section, and overlapping surfaces simply join. Surfaces the plane misses are skipped.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { AMBER, CLIP, CLIP_ON } from './materials.js';

const DIM = [128, 152, 110], ORIGIN = [-76, -106, -64], STEP = 1.2, CENTRE = [0, -15, 2]; // must match scripts/build-*.mjs
const AXES = {
  x: { normal: new THREE.Vector3(-1, 0, 0), range: [-0.66, 0.66] },
  y: { normal: new THREE.Vector3(0, -1, 0), range: [-0.62, 0.56] },
  z: { normal: new THREE.Vector3(0, 0, 1), range: [-0.82, 0.82] },
};

// Position-only copy of one mesh, or of several meshes that together form one closed surface.
function merged(list) {
  if (list.length === 1) return list[0].geometry;
  return mergeGeometries(list.map(({ geometry }) => {
    const o = new THREE.BufferGeometry();
    o.setAttribute('position', geometry.attributes.position);
    o.setIndex(new THREE.BufferAttribute(Uint32Array.from(geometry.index.array), 1));
    return o;
  }));
}

async function loadVolume() {
  const res = await fetch('models/cortex-distance.bin.gz');
  if (!res.ok) throw new Error(`Slice data: ${res.status}`);
  const data = new Uint8Array(await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  const t = new THREE.Data3DTexture(data, ...DIM);
  t.format = THREE.RedFormat; t.minFilter = t.magFilter = THREE.LinearFilter; t.unpackAlignment = 1; t.needsUpdate = true;
  return t;
}

const MARK = new THREE.ShaderMaterial({
  uniforms: { uClip: CLIP, uClipOn: CLIP_ON }, side: THREE.DoubleSide, depthWrite: false, depthTest: false, colorWrite: false, toneMapped: false,
  stencilWrite: true, stencilFunc: THREE.AlwaysStencilFunc, stencilFail: THREE.IncrementWrapStencilOp, stencilZFail: THREE.IncrementWrapStencilOp, stencilZPass: THREE.IncrementWrapStencilOp, // see twoSided()
  vertexShader: 'uniform vec4 uClip; varying float vD; void main(){ vD = dot(position, uClip.xyz) + uClip.w; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
  fragmentShader: 'varying float vD; void main(){ if (vD < 0.) discard; gl_FragColor = vec4(1.); }',
});
const CAP_VERTEX = 'varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }';
const CAP_FRAGMENT = /* glsl */ `
  precision highp sampler3D;
  varying vec3 vW; uniform vec3 uColor, uAmber; uniform float uSel, uCortex; uniform sampler3D uVol;
  float h(vec3 p){ p = fract(p*vec3(.1031,.103,.0973)); p += dot(p,p.yxz+33.33); return fract((p.x+p.y)*p.z); }
  float n(vec3 p){ vec3 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(mix(h(i),h(i+vec3(1,0,0)),f.x),mix(h(i+vec3(0,1,0)),h(i+vec3(1,1,0)),f.x),f.y),mix(mix(h(i+vec3(0,0,1)),h(i+vec3(1,0,1)),f.x),mix(h(i+vec3(0,1,1)),h(i+vec3(1,1,1)),f.x),f.y),f.z); }
  void main(){
    vec3 c = uColor;
    if (uCortex > .5) {
      // three.js space back to scanner millimetres, then to voxel coordinates
      vec3 ras = vec3(vW.x*100. + ${CENTRE[0].toFixed(1)}, -vW.z*100. + ${CENTRE[1].toFixed(1)}, vW.y*100. + ${CENTRE[2].toFixed(1)});
      vec3 uvw = ((ras - vec3(${ORIGIN.map((v) => v.toFixed(1))})) / ${STEP.toFixed(1)} + .5) / vec3(${DIM.map((v) => v.toFixed(1))});
      float mm = texture(uVol, uvw).r * 255. / 32.;
      c = mix(vec3(.60,.34,.28), vec3(.86,.75,.63), smoothstep(2.1, 2.9, mm));
    }
    c *= .95 + .1 * n(vW * 60.);
    c = mix(c, uAmber * .8, uSel);
    gl_FragColor = vec4(c, 1.); // linear; the texture stores it as sRGB
  }`;

// three.js sets one stencil operation for both faces. While the marks are drawn, "increment" is turned into "back faces
// add, front faces subtract", so one draw does the work of two.
function twoSided(gl) {
  const plain = gl.stencilOp;
  gl.stencilOp = (a, b, c) => {
    if (c !== gl.INCR_WRAP) { plain.call(gl, a, b, c); return; }
    gl.stencilOpSeparate(gl.BACK, gl.INCR_WRAP, gl.INCR_WRAP, gl.INCR_WRAP); gl.stencilOpSeparate(gl.FRONT, gl.DECR_WRAP, gl.DECR_WRAP, gl.DECR_WRAP);
  };
  return () => { delete gl.stencilOp; };
}

const HALF = 0.92, MIDDLE = new THREE.Vector3(0, -0.06, 0.02); // the square, in model units, that always contains the whole cut face

export class Slicer {
  constructor(scene, texels = 2048) {
    this.plane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0);
    this.off = new THREE.Scene(); this.cam = new THREE.OrthographicCamera(-HALF, HALF, HALF, -HALF, 0.01, 6);
    this.groups = []; this.volume = null; this.quad = new THREE.PlaneGeometry(4, 4); this.stale = false; this.part = 1;
    this.target = new THREE.WebGLRenderTarget(texels, texels, { stencilBuffer: true, depthBuffer: true, colorSpace: THREE.SRGBColorSpace, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    this.face = new THREE.Mesh(new THREE.PlaneGeometry(HALF * 2, HALF * 2), new THREE.ShaderMaterial({
      uniforms: { uTex: { value: this.target.texture }, uPart: { value: 1 } }, side: THREE.DoubleSide, alphaToCoverage: true, toneMapped: false,
      vertexShader: 'uniform float uPart; varying vec2 vUv; void main(){ vUv = uv * uPart; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      fragmentShader: 'uniform sampler2D uTex; varying vec2 vUv; void main(){ vec4 t = texture2D(uTex, vUv); if (t.a < .02) discard; gl_FragColor = vec4(t.rgb / t.a, t.a);\n#include <colorspace_fragment>\n }',
    }));
    this.face.frustumCulled = false; this.face.visible = false; this.face.renderOrder = 3; scene.add(this.face);
  }

  // groups: [{ shells: [[mesh, ...], ...], color, cortex, pick }]. Order matters: later caps are drawn over earlier ones.
  // A 'pick' group only shows what is selected.
  build(groups) {
    groups.forEach((g, i) => {
      const order = 10 + i * 2;
      const marks = g.shells.map((list) => {
        const geo = merged(list); if (!geo.boundingBox) geo.computeBoundingBox();
        const m = new THREE.Mesh(geo, MARK); m.renderOrder = order; m.frustumCulled = false; m.matrixAutoUpdate = false; this.off.add(m); return m;
      });
      const cap = new THREE.Mesh(this.quad, new THREE.ShaderMaterial({
        uniforms: { uColor: { value: new THREE.Color(g.color) }, uAmber: { value: AMBER }, uSel: { value: g.pick ? 0.85 : 0 }, uVol: { value: null }, uCortex: { value: g.cortex ? 1 : 0 } },
        vertexShader: CAP_VERTEX, fragmentShader: CAP_FRAGMENT, side: THREE.DoubleSide, toneMapped: false, depthTest: false, depthWrite: false,
        stencilWrite: true, stencilRef: 0, stencilFunc: THREE.NotEqualStencilFunc, stencilFail: THREE.ReplaceStencilOp, stencilZFail: THREE.ReplaceStencilOp, stencilZPass: THREE.ReplaceStencilOp,
      }));
      cap.renderOrder = order + 1; cap.frustumCulled = false; this.off.add(cap);
      this.groups.push({ ...g, marks, cap });
    });
  }

  async ready() {
    if (!this.volume) { this.volume = await loadVolume(); for (const g of this.groups) g.cap.material.uniforms.uVol.value = this.volume; }
  }

  set(axis, pos) {
    const { normal, range } = AXES[axis], v = range[0] + (range[1] - range[0]) * pos;
    this.plane.normal.copy(normal); this.plane.constant = axis === 'z' ? -v : v;
    CLIP.value.set(normal.x, normal.y, normal.z, this.plane.constant);
    const at = this.plane.projectPoint(MIDDLE, new THREE.Vector3());
    this.cam.up.set(0, axis === 'y' ? 0 : 1, axis === 'y' ? -1 : 0); this.cam.position.copy(at).addScaledVector(normal, -2); this.cam.lookAt(at);
    this.face.position.copy(at); this.face.quaternion.copy(this.cam.quaternion);
    for (const g of this.groups) { g.cap.position.copy(at); g.cap.quaternion.copy(this.cam.quaternion); }
  }

  // solid(mesh) says whether a mesh is currently drawn solid; selected(mesh) whether it is highlighted.
  sync(solid, selected) {
    for (const g of this.groups) {
      let any = false;
      g.marks.forEach((mark, i) => {
        const on = this.plane.intersectsBox(mark.geometry.boundingBox) && g.shells[i].every(solid) && (!g.pick || g.shells[i].some(selected)); // a cap needs the whole closed surface
        any ||= on; mark.visible = on;
      });
      g.cap.visible = any;
    }
    this.stale = true;
  }

  // Redraw the cut face, at most once per frame however often the slider moved. While it moves, a smaller version is
  // drawn into a corner of the texture; a full one follows when it stops.
  update(renderer, moving) {
    const part = moving ? 0.5 : 1;
    if (!this.stale && !(part === 1 && this.part < 1)) return;
    this.stale = false; this.part = part; this.face.material.uniforms.uPart.value = part;
    const n = this.target.width * part; this.target.viewport.set(0, 0, n, n); this.target.scissor.set(0, 0, n, n); this.target.scissorTest = part < 1;
    const color = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
    renderer.setRenderTarget(this.target); renderer.setClearColor(0x000000, 0); renderer.clear();
    const done = twoSided(renderer.getContext()); renderer.render(this.off, this.cam); done();
    renderer.setRenderTarget(null); renderer.setClearColor(color, alpha);
  }
}
