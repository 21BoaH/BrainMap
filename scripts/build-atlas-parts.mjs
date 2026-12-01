// Packs source/fitted/*.obj (see fit-hra.mjs) into public/models/atlas-parts.glb.
// Kept apart from the main model because the license differs (CC BY 4.0).
import fs from 'node:fs';
import path from 'node:path';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import { Document, NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { quantize, reorder } from '@gltf-transform/functions';

const ROOT = path.resolve(import.meta.dirname, '..'), DIR = path.join(ROOT, 'source', 'fitted');
const S = 0.01, centre = [0, -15, 2]; // must match build-model.mjs
await MeshoptEncoder.ready; await MeshoptSimplifier.ready;

const doc = new Document(), buf = doc.createBuffer(), scene = doc.createScene('atlas-parts'), mat = doc.createMaterial('tissue');
doc.getRoot().getAsset().copyright = 'Adapted from 3D Reference Organ for Brain, Female, v1.4 (Human Reference Atlas; K. Browne, H. Schlehlein), CC BY 4.0, and the Allen Human Reference Atlas - 3D, 2020 (RRID:SCR_017764). Changed: fitted to another brain, smoothed and remeshed. Approximate.';
for (const file of fs.readdirSync(DIR).filter((f) => f.endsWith('.obj')).sort()) {
  const name = path.basename(file, '.obj'), [region, side] = name.split('__'), p = [], t = [];
  for (const l of fs.readFileSync(path.join(DIR, file), 'utf8').split('\n')) {
    const q = l.trim().split(/\s+/);
    if (q[0] === 'v') p.push(+q[1], +q[2], +q[3]); else if (q[0] === 'f') t.push(q[1] - 1, q[2] - 1, q[3] - 1);
  }
  const P = Float32Array.from(p), F = Uint32Array.from(t), N = new Float64Array(p.length);
  for (let i = 0; i < F.length; i += 3) {
    const [a, b, c] = [F[i] * 3, F[i + 1] * 3, F[i + 2] * 3], u = [0, 1, 2].map((k) => P[b + k] - P[a + k]), v = [0, 1, 2].map((k) => P[c + k] - P[a + k]);
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    for (const x of [a, b, c]) for (let k = 0; k < 3; k++) N[x + k] += n[k];
  }
  const want = region === 'optic-chiasm' || region === 'hypothalamus' ? 2200 : 1200;
  const keep = MeshoptSimplifier.simplify(F, P, 3, Math.min(F.length, want * 3), 0.02, [])[0];
  const map = new Map(), pos = [], nrm = [], idx = [];
  for (const v of keep) {
    if (!map.has(v)) {
      map.set(v, map.size); const l = Math.hypot(N[v * 3], N[v * 3 + 1], N[v * 3 + 2]) || 1;
      pos.push((P[v * 3] - centre[0]) * S, (P[v * 3 + 2] - centre[2]) * S, -(P[v * 3 + 1] - centre[1]) * S);
      nrm.push(N[v * 3] / l, N[v * 3 + 2] / l, -N[v * 3 + 1] / l);
    }
    idx.push(map.get(v));
  }
  const acc = (type, arr, norm = false) => doc.createAccessor().setType(type).setArray(arr).setNormalized(norm).setBuffer(buf);
  const bake = new Uint8Array(map.size * 4); for (let i = 0; i < map.size; i++) bake.set([245, 0, 128, 255], i * 4);
  const prim = doc.createPrimitive().setMaterial(mat).setIndices(acc('SCALAR', Uint16Array.from(idx))).setAttribute('POSITION', acc('VEC3', Float32Array.from(pos))).setAttribute('NORMAL', acc('VEC3', Float32Array.from(nrm))).setAttribute('_BAKE', acc('VEC4', bake, true));
  scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim)).setExtras({ region, side, kind: 'deep', fitted: true }));
  console.log(name, 'triangles', idx.length / 3);
}
await doc.transform(reorder({ encoder: MeshoptEncoder, target: 'size' }), quantize({ quantizationVolume: 'scene', quantizePosition: 14, quantizeNormal: 10 }));
doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
const file = path.join(ROOT, 'public', 'models', 'atlas-parts.glb');
await new NodeIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization]).registerDependencies({ 'meshopt.encoder': MeshoptEncoder }).write(file, doc);
console.log('file KB', Math.round(fs.statSync(file).size / 1024));
