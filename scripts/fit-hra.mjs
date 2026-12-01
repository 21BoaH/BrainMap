// Fits a few small structures from the Human Reference Atlas brain onto this brain, and writes source/fitted/*.obj (scanner mm).
// Usage: node scripts/fit-hra.mjs <folder with the extracted Brainder archives> <3d-allen-f-brain.glb>
// The atlas is an average brain made symmetric, so the result is approximate. The fit error is printed and saved.
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { NodeIO } from '@gltf-transform/core';

const ROOT = path.resolve(import.meta.dirname, '..'), SRC = path.resolve(process.argv[2]), GLB = path.resolve(process.argv[3]);
const sub = [path.join(SRC, 'subcortical_obj', 'x', 'subcortical_obj'), path.join(SRC, 'subcortical_obj')].find((p) => fs.existsSync(p));

// ---------- load ----------
const merge = (list) => { const pos = [], idx = []; for (const o of list) { const b = pos.length / 3; for (const v of o.pos) pos.push(v); for (const i of o.idx) idx.push(i + b); } return { pos, idx }; };
function obj(name) {
  const pos = [], idx = [];
  for (const l of fs.readFileSync(path.join(sub, `${name}.obj`), 'utf8').split('\n')) {
    const p = l.trim().split(/\s+/);
    if (p[0] === 'v') pos.push(+p[1], +p[2], +p[3]); else if (p[0] === 'f') idx.push(parseInt(p[1]) - 1, parseInt(p[2]) - 1, parseInt(p[3]) - 1);
  }
  return { pos, idx };
}
const doc = await new NodeIO().read(GLB), nodes = new Map();
for (const n of doc.getRoot().listNodes()) {
  if (!n.getMesh()) continue;
  const m = new THREE.Matrix4().fromArray(n.getWorldMatrix()), list = [];
  for (const p of n.getMesh().listPrimitives()) {
    const a = p.getAttribute('POSITION'), pos = [], v = new THREE.Vector3(), e = [];
    // Atlas metres (y up, z front) to millimetres in scanner order (x, y front, z up). Swapping two axes mirrors the model,
    // which puts "_L" on the left. The atlas is symmetric, so mirroring does not change the shapes.
    for (let i = 0; i < a.getCount(); i++) { v.fromArray(a.getElement(i, e)).applyMatrix4(m); pos.push(v.x * 1000, v.z * 1000, v.y * 1000); }
    const idx = Array.from(p.getIndices().getArray()); list.push({ pos, idx });
  }
  nodes.set(n.getName().replace('Allen_', ''), merge(list));
}
const hra = (...names) => merge(names.map((n) => { if (!nodes.has(n)) throw new Error(`atlas has no ${n}`); return nodes.get(n); }));

// ---------- shared structures ----------
const PAIRS = [];
for (const [S, s] of [['Left', 'L'], ['Right', 'R']]) {
  PAIRS.push([`thalamus ${s}`, obj(`${S}-Thalamus-Proper`), hra(`thalamus_${s}`)]);
  PAIRS.push([`putamen ${s}`, obj(`${S}-Putamen`), hra(`putamen_${s}`)]);
  PAIRS.push([`caudate ${s}`, obj(`${S}-Caudate`), hra(`head_of_caudate_${s}`, `body_of_caudate_${s}`)]);
  PAIRS.push([`pallidum ${s}`, obj(`${S}-Pallidum`), hra(`external_segment_of_globus_pallidus_${s}`, `internal_segment_of_globus_pallidus_${s}`)]);
  PAIRS.push([`amygdala ${s}`, obj(`${S}-Amygdala`), hra(`amygdaloid_complex_${s}`)]);
  PAIRS.push([`hippocampus ${s}`, obj(`${S}-Hippocampus`), hra(`head_of_hippocampus_${s}`, `body_of_hippocampus_${s}`, `tail_of_hippocampus_${s}`)]);
  PAIRS.push([`accumbens ${s}`, obj(`${S}-Accumbens-area`), hra(`nucleus_accumbens_${s}`)]);
}
PAIRS.push(['third ventricle', obj('3rd-Ventricle'), hra('third_ventricle_L', 'third_ventricle_R')]);
PAIRS.push(['fourth ventricle', obj('4th-Ventricle'), hra('fourth_ventricle_L', 'fourth_ventricle_R')]);
PAIRS.push(['corpus callosum', merge(['Anterior', 'Mid_Anterior', 'Central', 'Mid_Posterior', 'Posterior'].map((n) => obj(`CC_${n}`))), null]);

const rng = (() => { let s = 12345; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); })();
function sample({ pos, idx }, n) {
  const A = [], T = idx.length / 3; let tot = 0;
  const P = (i) => new THREE.Vector3(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
  for (let t = 0; t < T; t++) { const a = P(idx[t * 3]), b = P(idx[t * 3 + 1]).sub(a), c = P(idx[t * 3 + 2]).sub(a); tot += b.cross(c).length() / 2; A.push(tot); }
  return Array.from({ length: n }, () => {
    const r = rng() * tot; let lo = 0, hi = T - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (A[m] < r) lo = m + 1; else hi = m; }
    let u = rng(), v = rng(); if (u + v > 1) { u = 1 - u; v = 1 - v; }
    const a = P(idx[lo * 3]), b = P(idx[lo * 3 + 1]).sub(a), c = P(idx[lo * 3 + 2]).sub(a); return a.addScaledVector(b, u).addScaledVector(c, v);
  });
}
const mean = (l) => l.reduce((m, p) => m.add(p), new THREE.Vector3()).divideScalar(l.length);

// ---------- affine least squares ----------
function solve(M, B) { // Gauss-Jordan on a 4x4 normal matrix with three right-hand sides
  const n = M.length, a = M.map((r, i) => [...r, ...B[i]]);
  for (let c = 0; c < n; c++) { let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(a[r][c]) > Math.abs(a[p][c])) p = r; [a[c], a[p]] = [a[p], a[c]]; const d = a[c][c]; for (let k = c; k < a[c].length; k++) a[c][k] /= d; for (let r = 0; r < n; r++) if (r !== c) { const f = a[r][c]; for (let k = c; k < a[c].length; k++) a[r][k] -= f * a[c][k]; } }
  return a.map((r) => r.slice(n));
}
function affine(from, to, w = null) {
  const M = Array.from({ length: 4 }, () => new Float64Array(4)), B = Array.from({ length: 4 }, () => new Float64Array(3));
  from.forEach((p, i) => { const x = [p.x, p.y, p.z, 1], y = [to[i].x, to[i].y, to[i].z], k = w ? w[i] : 1; for (let r = 0; r < 4; r++) { for (let c = 0; c < 4; c++) M[r][c] += k * x[r] * x[c]; for (let c = 0; c < 3; c++) B[r][c] += k * x[r] * y[c]; } });
  return solve(M.map((r) => [...r]), B.map((r) => [...r])); // rows: coefficients of x, y, z, 1 for each output axis
}
const apply = (T, p) => new THREE.Vector3(...[0, 1, 2].map((c) => T[0][c] * p.x + T[1][c] * p.y + T[2][c] * p.z + T[3][c]));
const det = (T) => new THREE.Matrix3().set(T[0][0], T[0][1], T[0][2], T[1][0], T[1][1], T[1][2], T[2][0], T[2][1], T[2][2]).determinant();

const use = PAIRS.filter(([, , h]) => h).map(([name, mine, h]) => ({ name, mine, pm: sample(mine, 1500), ph: sample(h, 1500) }));
for (const u of use) { u.cm = mean(u.pm); u.ch = mean(u.ph); const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(u.mine.pos), 3)); g.setIndex(new THREE.BufferAttribute(Uint32Array.from(u.mine.idx), 1)); u.bvh = new MeshBVH(g); }

// Step 1: structure centres. Reject any structure whose centre disagrees with the rest (mislabelled or very different in this person).
let good = use, T;
for (let it = 0; it < 4; it++) {
  T = affine(good.map((u) => u.ch), good.map((u) => u.cm));
  const err = good.map((u) => apply(T, u.ch).distanceTo(u.cm)), med = [...err].sort((a, b) => a - b)[err.length >> 1], keep = good.filter((_, i) => err[i] < Math.max(6, med * 3));
  if (keep.length === good.length) break; console.log('rejected', good.filter((u) => !keep.includes(u)).map((u) => u.name).join(', ')); good = keep;
}
// Step 2: refine on the surfaces of the structures around the target area.
const near = good.filter((u) => /thalamus|third|pallidum|putamen|accumbens|amygdala/.test(u.name)), tmp = {};
const icp = (set, T0, rounds = 40) => {
  let t = T0;
  for (let it = 0; it < rounds; it++) {
    const a = [], b = [], w = [];
    for (const u of set) for (let i = it % 3; i < u.ph.length; i += 3) { const q = apply(t, u.ph[i]), h = u.bvh.closestPointToPoint(q, tmp, 0, 12); if (!h) continue; a.push(u.ph[i]); b.push(h.point.clone()); w.push(1 / (1 + (h.distance / 2.5) ** 2)); }
    for (const u of set) { a.push(u.ch); b.push(u.cm); w.push(60); } // keep centres anchored
    t = affine(a, b, w);
  }
  return t;
};
T = icp(near, T);
const report = { note: 'Millimetres. Atlas structure mapped onto this brain, compared with the same structure measured in this brain.', structures: {} };
const surf = (u, t) => { let s = 0, n = 0; for (let i = 0; i < u.ph.length; i += 3) { const h = u.bvh.closestPointToPoint(apply(t, u.ph[i]), tmp); s += h.distance; n++; } return s / n; };
for (const u of use) report.structures[u.name] = { centre: +apply(T, u.ch).distanceTo(u.cm).toFixed(2), surface: +surf(u, T).toFixed(2), used: near.includes(u) };
// Honest test: fit again without one pair of structures, then see how far off that pair lands.
report.leftOut = {};
for (const key of ['thalamus', 'pallidum', 'third ventricle', 'amygdala', 'accumbens']) {
  const rest = near.filter((u) => !u.name.startsWith(key)), t = icp(rest, affine(good.filter((u) => !u.name.startsWith(key)).map((u) => u.ch), good.filter((u) => !u.name.startsWith(key)).map((u) => u.cm)), 25);
  const out = use.filter((u) => u.name.startsWith(key)); report.leftOut[key] = +(out.reduce((s, u) => s + apply(t, u.ch).distanceTo(u.cm), 0) / out.length).toFixed(2);
}
report.determinant = +det(T).toFixed(3);
report.axisScale = [0, 1, 2].map((r) => +Math.hypot(...T[r]).toFixed(3));
console.log(JSON.stringify(report, null, 1));

// ---------- rebuild the parts as smooth closed surfaces ----------
// The atlas meshes are coarse. Fill them on a fine grid, blur slightly, and extract one smooth surface.
function solidify(meshes, h = 0.35, blur = 2) {
  const placed = meshes.map(({ pos, idx }) => { const p = new Float32Array(pos.length); for (let i = 0; i < pos.length; i += 3) apply(T, new THREE.Vector3(pos[i], pos[i + 1], pos[i + 2])).toArray(p, i); const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(p, 3)); g.setIndex(new THREE.BufferAttribute(Uint32Array.from(idx), 1)); return { g, bvh: new MeshBVH(g) }; });
  const box = new THREE.Box3(); for (const { g } of placed) { g.computeBoundingBox(); box.union(g.boundingBox); } box.expandByScalar(h * (blur + 4));
  const dim = ['x', 'y', 'z'].map((k) => Math.ceil((box.max[k] - box.min[k]) / h)), [nx, ny, nz] = dim;
  let f = new Float32Array(nx * ny * nz); const ray = new THREE.Ray(), at = (x, y, z) => (z * ny + y) * nx + x;
  for (const { bvh } of placed) for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) {
    ray.origin.set(box.min.x - 1, box.min.y + (y + 0.503) * h, box.min.z + (z + 0.507) * h); ray.direction.set(1, 0, 0);
    const hits = bvh.raycast(ray, THREE.DoubleSide).map((q) => q.distance - 1).sort((a, b) => a - b).filter((d, i, l) => !i || d - l[i - 1] > 1e-4);
    for (let k = 0; k + 1 < hits.length; k += 2) for (let x = Math.max(0, Math.ceil(hits[k] / h - 0.5)); x < nx && (x + 0.5) * h < hits[k + 1]; x++) f[at(x, y, z)] = 1;
  }
  for (let it = 0; it < blur; it++) for (const s of [1, nx, nx * ny]) { const g = f.slice(); for (let i = s; i < f.length - s; i++) g[i] = f[i] * 0.5 + (f[i - s] + f[i + s]) * 0.25; f = g; }
  // Naive surface nets
  const pos = [], idx = [], id = new Int32Array(f.length).fill(-1), L = 0.45;
  const C = [0, 1, 2, 3, 4, 5, 6, 7].map((c) => [c & 1, (c >> 1) & 1, c >> 2]), E = []; for (let a = 0; a < 8; a++) for (let b = a + 1; b < 8; b++) if ([1, 2, 4].includes(a ^ b)) E.push([a, b]);
  for (let z = 0; z < nz - 1; z++) for (let y = 0; y < ny - 1; y++) for (let x = 0; x < nx - 1; x++) {
    const v = C.map(([i, j, k]) => f[at(x + i, y + j, z + k)] - L); if (v.every((q) => q < 0) || v.every((q) => q >= 0)) continue;
    let n = 0; const s = [0, 0, 0]; for (const [a, b] of E) if (v[a] < 0 !== v[b] < 0) { const t = v[a] / (v[a] - v[b]); for (let k = 0; k < 3; k++) s[k] += C[a][k] + t * (C[b][k] - C[a][k]); n++; }
    id[at(x, y, z)] = pos.length / 3; pos.push(box.min.x + (x + 0.5 + s[0] / n) * h, box.min.y + (y + 0.5 + s[1] / n) * h, box.min.z + (z + 0.5 + s[2] / n) * h);
  }
  const step = [1, nx, nx * ny];
  for (let i = 0; i < f.length; i++) for (let d = 0; d < 3; d++) {
    const j = i + step[d]; if (j >= f.length || f[i] < L === f[j] < L) continue;
    const u = step[(d + 1) % 3], w = step[(d + 2) % 3], q = [i, i - u, i - u - w, i - w].map((k) => id[k]); if (q.some((k) => k === undefined || k < 0)) continue;
    const [a, b, c, e] = f[i] >= L ? q : [q[3], q[2], q[1], q[0]]; idx.push(a, b, c, a, c, e);
  }
  return { pos, idx };
}
const PARTS = {
  'hypothalamus__L': [['hypothalamus_L', 'supraoptic_region_of_HTH_L', 'preoptic_region_of_HTH_L', 'tuberal_region_of_HTH_L', 'mammillary_region_of_HTH_L']],
  'hypothalamus__R': [['hypothalamus_R', 'supraoptic_region_of_HTH_R', 'preoptic_region_of_HTH_R', 'tuberal_region_of_HTH_R', 'mammillary_region_of_HTH_R']],
  'substantia-nigra__L': [['substantia_nigra_L']], 'substantia-nigra__R': [['substantia_nigra_R']],
  'pineal__M': [['pineal_body_L', 'pineal_body_R']], 'optic-chiasm__M': [['VH_F_optic_chiasm']],
};
const fullDir = [path.join(SRC, 'pial_Full_obj', 'x', 'pial_Full_obj'), path.join(SRC, 'pial_Full_obj')].find((p) => fs.existsSync(p));
function full(h) { const keep = []; const pos = [], idx = keep; for (const l of fs.readFileSync(path.join(fullDir, h + '.pial.obj'), 'utf8').split('\n')) { const p = l.trim().split(/\s+/); if (p[0] === 'v') pos.push(+p[1], +p[2], +p[3]); else if (p[0] === 'f') idx.push(parseInt(p[1]) - 1, parseInt(p[2]) - 1, parseInt(p[3]) - 1); } return { pos, idx }; }
const bvhOf = (o) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(o.pos), 3)); g.setIndex(new THREE.BufferAttribute(Uint32Array.from(o.idx), 1)); return new MeshBVH(g); };
const inside = (bvh, p) => bvh.raycast(new THREE.Ray(p, new THREE.Vector3(0.577, 0.5774, 0.5776).normalize()), THREE.DoubleSide).length % 2 === 1;
const named = { 'ventral DC L': obj('Left-VentralDC'), 'ventral DC R': obj('Right-VentralDC'), 'brainstem': obj('Brain-Stem'), 'third ventricle': obj('3rd-Ventricle'), 'thalamus L': obj('Left-Thalamus-Proper'), 'thalamus R': obj('Right-Thalamus-Proper'), 'CC posterior': obj('CC_Posterior'), 'fourth ventricle': obj('4th-Ventricle'), 'left hemisphere': full('lh'), 'right hemisphere': full('rh') };
const bv = Object.fromEntries(Object.entries(named).map(([k, o]) => [k, bvhOf(o)]));
fs.mkdirSync(path.join(ROOT, 'source', 'fitted'), { recursive: true });
report.parts = {};
for (const [name, [list]] of Object.entries(PARTS)) {
  const o = solidify(list.map((n) => hra(n)), name.startsWith('pineal') ? 0.25 : 0.35, 2), vol = [];
  // The pineal gland rests on the back of the midbrain. Move it out along the shortest of a few directions until it does.
  const moved = new THREE.Vector3();
  if (name.startsWith('pineal')) {
    const start = sample(o, 500), overlap = (d) => start.filter((p) => ['brainstem', 'third ventricle', 'thalamus L', 'thalamus R', 'CC posterior'].some((k) => inside(bv[k], p.clone().add(d)))).length / start.length;
    const dirs = [[0, 0, 1], [0, -0.5, 0.87], [0, -0.87, 0.5], [0, -1, 0], [0.25, -0.5, 0.83], [-0.25, -0.5, 0.83], [0.25, 0, 0.97], [0.15, -0.8, 0.58]].map((d) => new THREE.Vector3(...d).normalize());
    search: for (let m = 0.25; m <= 8; m += 0.25) for (const d of dirs) if (overlap(d.clone().multiplyScalar(m)) < 0.12) { moved.copy(d).multiplyScalar(m); break search; }
    for (let i = 0; i < o.pos.length; i += 3) { o.pos[i] += moved.x; o.pos[i + 1] += moved.y; o.pos[i + 2] += moved.z; }
  }
  const pts = sample(o, 600), c = mean(pts);
  for (let i = 0; i < o.idx.length; i += 3) { const [a, b, d] = [0, 1, 2].map((k) => new THREE.Vector3().fromArray(o.pos, o.idx[i + k] * 3)); vol.push(a.dot(b.cross(d)) / 6); }
  const r = { movedMm: moved.toArray().map((v) => +v.toFixed(2)), triangles: o.idx.length / 3, volumeMm3: Math.round(vol.reduce((s, v) => s + v, 0)), centre: c.toArray().map((v) => +v.toFixed(1)), distanceMm: {}, share: {} };
  // share of the solid's interior lying in each measured structure
  const bb = new THREE.Box3().setFromPoints(pts), self = bvhOf(o), vox = [];
  for (let x = bb.min.x; x < bb.max.x; x += 0.6) for (let y = bb.min.y; y < bb.max.y; y += 0.6) for (let z = bb.min.z; z < bb.max.z; z += 0.6) { const p = new THREE.Vector3(x, y, z); if (inside(self, p)) vox.push(p); }
  for (const [k, b] of Object.entries(bv)) { const s = vox.filter((p) => inside(b, p)).length / vox.length; if (s > 0.02) r.share[k] = +s.toFixed(2); r.distanceMm[k] = +Math.min(...pts.map((p) => b.closestPointToPoint(p, tmp).distance)).toFixed(1); }
  report.parts[name] = r;
  fs.writeFileSync(path.join(ROOT, 'source', 'fitted', `${name}.obj`), '# Derived from the Human Reference Atlas brain (CC BY 4.0), fitted to the Brainder brain\n' + Array.from({ length: o.pos.length / 3 }, (_, i) => `v ${o.pos.slice(i * 3, i * 3 + 3).map((v) => v.toFixed(4)).join(' ')}`).join('\n') + '\n' + Array.from({ length: o.idx.length / 3 }, (_, i) => `f ${o.idx.slice(i * 3, i * 3 + 3).map((v) => v + 1).join(' ')}`).join('\n') + '\n');
  console.log(name, JSON.stringify(r));
}
fs.writeFileSync(path.join(ROOT, 'source', 'fitted', 'fit-report.json'), JSON.stringify(report, null, 1));
