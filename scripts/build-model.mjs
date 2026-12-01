// Builds public/models/brain-{high,low}.glb from the Brainder OBJ archives.
// Usage: node scripts/build-model.mjs <folder holding the three extracted archives>
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import { Document, NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { quantize, reorder } from '@gltf-transform/functions';

const ROOT = path.resolve(import.meta.dirname, '..');
const SRC = path.resolve(process.argv[2] ?? path.join(ROOT, 'source', 'extracted'));
const OUT = path.join(ROOT, 'public', 'models');
const find = (name) => {
  for (const p of [path.join(SRC, name, 'x', name), path.join(SRC, name)]) if (fs.existsSync(p)) return p;
  throw new Error(`Missing ${name} in ${SRC}`);
};
const DIR = { full: find('pial_Full_obj'), dk: find('pial_DK_obj'), sub: find('subcortical_obj') };

const content = JSON.parse(fs.readFileSync(path.join(ROOT, 'research', 'regions.json'), 'utf8'));
const byLabel = new Map();
for (const r of content.regions) for (const l of r.mesh.labels) byLabel.set(l, r.id);

// ---------- helpers ----------
function loadObj(file) {
  const pos = [], idx = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (line.startsWith('v ')) { const p = line.trim().split(/\s+/); pos.push(+p[1], +p[2], +p[3]); }
    else if (line.startsWith('f ')) { const p = line.trim().split(/\s+/); idx.push(parseInt(p[1]) - 1, parseInt(p[2]) - 1, parseInt(p[3]) - 1); }
  }
  return { pos: new Float32Array(pos), idx: new Uint32Array(idx) };
}
const key = (x, y, z) => `${Math.round(x * 1e3)},${Math.round(y * 1e3)},${Math.round(z * 1e3)}`;

function edgeReport(idx) {
  const e = new Map();
  for (let i = 0; i < idx.length; i += 3) for (const [a, b] of [[0, 1], [1, 2], [2, 0]]) {
    const x = idx[i + a], y = idx[i + b], k = x < y ? x * 4194304 + y : y * 4194304 + x;
    e.set(k, (e.get(k) ?? 0) + 1);
  }
  let open = 0; for (const n of e.values()) if (n !== 2) open++;
  return open;
}

function normalsOf(pos, idx) {
  const n = new Float64Array(pos.length);
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    for (const k of [a, b, c]) { n[k] += x; n[k + 1] += y; n[k + 2] += z; }
  }
  const out = new Float32Array(pos.length);
  for (let i = 0; i < n.length; i += 3) {
    const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1;
    out[i] = n[i] / l; out[i + 1] = n[i + 1] / l; out[i + 2] = n[i + 2] / l;
  }
  return out;
}
function signedVolume(pos, idx) {
  let v = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    v += pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1]) - pos[a + 1] * (pos[b] * pos[c + 2] - pos[b + 2] * pos[c]) + pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c]);
  }
  return v / 6;
}
function neighbours(nv, idx) {
  const sets = Array.from({ length: nv }, () => []);
  for (let i = 0; i < idx.length; i += 3) for (const [a, b] of [[0, 1], [1, 2], [2, 0]]) {
    const x = idx[i + a], y = idx[i + b];
    if (!sets[x].includes(y)) sets[x].push(y);
    if (!sets[y].includes(x)) sets[y].push(x);
  }
  return sets;
}
// Volume-preserving smoothing: removes voxel stair-steps from the scan segmentation.
function taubin(pos, idx, iterations) {
  const nb = neighbours(pos.length / 3, idx);
  let p = Float64Array.from(pos);
  for (let it = 0; it < iterations * 2; it++) {
    const f = it % 2 ? -0.53 : 0.5, q = p.slice();
    nb.forEach((list, i) => {
      if (!list.length) return;
      for (let k = 0; k < 3; k++) { let s = 0; for (const j of list) s += p[j * 3 + k]; q[i * 3 + k] += f * (s / list.length - p[i * 3 + k]); }
    });
    p = q;
  }
  return Float32Array.from(p);
}
function curvatureOf(pos, nrm, idx) {
  const nb = neighbours(pos.length / 3, idx);
  let c = new Float32Array(pos.length / 3);
  nb.forEach((list, i) => {
    if (!list.length) return;
    let d = 0, len = 0;
    for (const j of list) {
      const x = pos[j * 3] - pos[i * 3], y = pos[j * 3 + 1] - pos[i * 3 + 1], z = pos[j * 3 + 2] - pos[i * 3 + 2];
      d += x * nrm[i * 3] + y * nrm[i * 3 + 1] + z * nrm[i * 3 + 2]; len += Math.hypot(x, y, z);
    }
    c[i] = len ? -d / len : 0;
  });
  for (let it = 0; it < 4; it++) { const q = c.slice(); nb.forEach((l, i) => { let s = c[i]; for (const j of l) s += c[j]; q[i] = s / (l.length + 1); }); c = q; }
  return c;
}

// ---------- fold depth: distance to a morphological closing of the hemisphere ----------
function edt(src, [nx, ny, nz]) { // squared distance to voxels where src = 1
  const INF = 1e12, d = new Float64Array(src.length);
  for (let i = 0; i < src.length; i++) d[i] = src[i] ? 0 : INF;
  const n = Math.max(nx, ny, nz), f = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  const line = (start, stride, len) => {
    for (let i = 0; i < len; i++) f[i] = d[start + i * stride];
    let k = 0; v[0] = 0; z[0] = -INF; z[1] = INF;
    for (let q = 1; q < len; q++) {
      let s;
      do { const r = v[k]; s = (f[q] + q * q - f[r] - r * r) / (2 * q - 2 * r); } while (s <= z[k] && --k > -1);
      k++; v[k] = q; z[k] = s; z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < len; q++) { while (z[k + 1] < q) k++; d[start + q * stride] = (q - v[k]) ** 2 + f[v[k]]; }
  };
  for (let z0 = 0; z0 < nz; z0++) for (let y = 0; y < ny; y++) line((z0 * ny + y) * nx, 1, nx);
  for (let z0 = 0; z0 < nz; z0++) for (let x = 0; x < nx; x++) line(z0 * ny * nx + x, nx, ny);
  for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) line(y * nx + x, nx * ny, nz);
  return d;
}
function foldDepth(pos, idx, radius) {
  const pad = radius + 4, mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
  for (let i = 0; i < pos.length; i++) { mn[i % 3] = Math.min(mn[i % 3], pos[i]); mx[i % 3] = Math.max(mx[i % 3], pos[i]); }
  const o = mn.map((v) => Math.floor(v) - pad), dim = mx.map((v, i) => Math.ceil(v) + pad - o[i] + 1), [nx, ny, nz] = dim;
  const at = (x, y, z) => (z * ny + y) * nx + x;
  const shell = new Uint8Array(nx * ny * nz);
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    for (let u = 0; u <= 4; u++) for (let w = 0; w <= 4 - u; w++) {
      const s = u / 4, t = w / 4, r = 1 - s - t;
      shell[at(...[0, 1, 2].map((k) => Math.round(pos[a + k] * r + pos[b + k] * s + pos[c + k] * t - o[k])))] = 1;
    }
  }
  const outside = new Uint8Array(shell.length), stack = [0]; outside[0] = 1;
  while (stack.length) {
    const i = stack.pop(), x = i % nx, y = ((i / nx) | 0) % ny, z = (i / (nx * ny)) | 0;
    const go = (j, ok) => { if (ok && !outside[j] && !shell[j]) { outside[j] = 1; stack.push(j); } };
    go(i - 1, x > 0); go(i + 1, x < nx - 1); go(i - nx, y > 0); go(i + nx, y < ny - 1); go(i - nx * ny, z > 0); go(i + nx * ny, z < nz - 1);
  }
  const inside = outside.map((v) => (v ? 0 : 1));
  const d1 = edt(inside, dim);
  const beyond = new Uint8Array(d1.length); for (let i = 0; i < d1.length; i++) beyond[i] = d1[i] > radius * radius ? 1 : 0;
  const d2 = edt(beyond, dim);
  const out = new Float32Array(pos.length / 3);
  for (let i = 0; i < out.length; i++) {
    const p = [0, 1, 2].map((k) => pos[i * 3 + k] - o[k]), q = p.map(Math.floor), f = p.map((v, k) => v - q[k]);
    let s = 0;
    for (let c = 0; c < 8; c++) {
      const b = [c & 1, (c >> 1) & 1, c >> 2];
      s += Math.sqrt(d2[at(q[0] + b[0], q[1] + b[1], q[2] + b[2])]) * b.reduce((m, v, k) => m * (v ? f[k] : 1 - f[k]), 1);
    }
    out[i] = Math.max(0, s - radius);
  }
  return out;
}

// ---------- ambient occlusion ----------
const RAYS = 56, dirs = [];
for (let i = 0; i < RAYS; i++) { const u = (i + 0.5) / RAYS, r = Math.sqrt(u), t = i * 2.399963; dirs.push([r * Math.cos(t), r * Math.sin(t), Math.sqrt(1 - u)]); }
function occlusion(pos, nrm, verts, occPos, occIdx, reach) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(occPos, 3)); g.setIndex(new THREE.BufferAttribute(Uint32Array.from(occIdx), 1));
  const bvh = new MeshBVH(g), ray = new THREE.Ray(), n = new THREE.Vector3(), t = new THREE.Vector3(), b = new THREE.Vector3();
  const ao = new Float32Array(pos.length / 3).fill(1);
  for (const i of verts) {
    n.set(nrm[i * 3], nrm[i * 3 + 1], nrm[i * 3 + 2]);
    t.set(Math.abs(n.x) > 0.9 ? 0 : 1, Math.abs(n.x) > 0.9 ? 1 : 0, 0).cross(n).normalize(); b.crossVectors(n, t);
    let open = 0;
    for (const [x, y, z] of dirs) {
      ray.direction.set(0, 0, 0).addScaledVector(t, x).addScaledVector(b, y).addScaledVector(n, z);
      ray.origin.set(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]).addScaledVector(n, 0.12);
      const h = bvh.raycastFirst(ray, THREE.DoubleSide, 0, reach);
      open += h ? Math.pow(h.distance / reach, 1.2) : 1;
    }
    ao[i] = open / RAYS;
  }
  return ao;
}

// ---------- assemble ----------
// Each part: { name, region, side, pos, nrm, bake, lod: { high: idx, low: idx } } in scanner millimetres.
const parts = [];
const compact = (full, idx) => {
  const map = new Map(), pos = [], nrm = [], bake = [], out = new Uint32Array(idx.length);
  for (let i = 0; i < idx.length; i++) {
    const v = idx[i]; let n = map.get(v);
    if (n === undefined) { n = map.size; map.set(v, n); for (let k = 0; k < 3; k++) { pos.push(full.pos[v * 3 + k]); nrm.push(full.nrm[v * 3 + k]); } bake.push(full.ao[v], full.depth[v], full.curv[v]); }
    out[i] = n;
  }
  return { pos, nrm, bake, idx: out };
};
const usedOf = (...lists) => { const s = new Set(); for (const l of lists) for (const v of l) s.add(v); return s; };

await MeshoptSimplifier.ready; await MeshoptEncoder.ready;

for (const h of ['lh', 'rh']) {
  const side = h === 'lh' ? 'L' : 'R';
  const full = loadObj(path.join(DIR.full, `${h}.pial.obj`));
  const nv = full.pos.length / 3;
  const index = new Map(); for (let i = 0; i < nv; i++) index.set(key(full.pos[i * 3], full.pos[i * 3 + 1], full.pos[i * 3 + 2]), i);
  const label = new Int16Array(nv).fill(-1), names = [];
  // Faces copied whole carry original vertices; vertices the splitter invented simply do not match.
  for (const f of fs.readdirSync(DIR.dk).filter((f) => f.startsWith(`${h}.`)).sort()) {
    const li = names.push(f.split('.')[3] === 'obj' ? f.split('.')[2] : f.split('.')[3]) - 1, o = loadObj(path.join(DIR.dk, f));
    for (let i = 0; i < o.pos.length; i += 3) { const v = index.get(key(o.pos[i], o.pos[i + 1], o.pos[i + 2])); if (v !== undefined) label[v] = li; }
  }
  const unmatched = label.filter((l) => l < 0).length;
  if (unmatched) { // fill any gaps from neighbours
    const nb = neighbours(nv, full.idx);
    for (let guard = 0; guard < 50 && label.some((l) => l < 0); guard++) nb.forEach((l, i) => { if (label[i] < 0) { const k = l.find((j) => label[j] >= 0); if (k !== undefined) label[i] = label[k]; } });
  }
  // Cut mixed faces at edge midpoints. Both faces of a mixed edge use the same midpoint, so there are no T-junctions.
  const pos = Array.from(full.pos), mids = new Map(), faces = [], freg = [];
  const mid = (a, b) => { const k = a < b ? a * 4194304 + b : b * 4194304 + a; if (!mids.has(k)) { mids.set(k, pos.length / 3); for (let c = 0; c < 3; c++) pos.push((full.pos[a * 3 + c] + full.pos[b * 3 + c]) / 2); } return mids.get(k); };
  const push = (r, ...t) => { faces.push(...t); freg.push(r); };
  for (let i = 0; i < full.idx.length; i += 3) {
    const [a, b, c] = full.idx.subarray(i, i + 3), [la, lb, lc] = [label[a], label[b], label[c]];
    if (la === lb && lb === lc) push(la, a, b, c);
    else if (la !== lb && lb !== lc && la !== lc) {
      const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a), m = pos.length / 3;
      for (let k = 0; k < 3; k++) pos.push((full.pos[a * 3 + k] + full.pos[b * 3 + k] + full.pos[c * 3 + k]) / 3);
      push(la, a, ab, m); push(la, a, m, ca); push(lb, b, bc, m); push(lb, b, m, ab); push(lc, c, ca, m); push(lc, c, m, bc);
    } else { // one vertex differs: rotate it to position p
      const [p, q, r] = lb === lc ? [a, b, c] : la === lc ? [b, c, a] : [c, a, b];
      const pq = mid(p, q), rp = mid(r, p);
      push(label[p], p, pq, rp); push(label[q], pq, q, r); push(label[q], pq, r, rp);
    }
  }
  const P = Float32Array.from(pos), F = Uint32Array.from(faces);
  if (signedVolume(P, F) < 0) throw new Error(`${h} is inside out`);
  const nrm = normalsOf(P, F), depth = foldDepth(P, F, 12), curv = curvatureOf(P, nrm, F);
  console.log(h, 'vertices', P.length / 3, 'faces', F.length / 3, 'open edges', edgeReport(F), 'unmatched labels', unmatched, 'labels', names.length, 'volume cm3', (signedVolume(P, F) / 1000).toFixed(0));
  // Duplicate border vertices per region. The simplifier treats them as seams and keeps both sides identical.
  const dup = new Map(), src = [], vreg = [], U = new Uint32Array(F.length);
  for (let i = 0; i < F.length; i++) { const k = freg[(i / 3) | 0] * 1e7 + F[i]; if (!dup.has(k)) { dup.set(k, src.length); src.push(F[i]); vreg.push(freg[(i / 3) | 0]); } U[i] = dup.get(k); }
  const UP = new Float32Array(src.length * 3); src.forEach((v, i) => UP.set(P.subarray(v * 3, v * 3 + 3), i * 3));
  const lod = {};
  for (const [name, tris] of [['high', 170000], ['low', 60000]]) {
    const [r, err] = MeshoptSimplifier.simplify(U, UP, 3, tris * 3, 0.02, []);
    const w = Uint32Array.from(r, (i) => src[i]);
    lod[name] = r; console.log('  ', name, 'triangles', r.length / 3, 'error', err.toFixed(5), 'open edges', edgeReport(w));
  }
  const used = usedOf(Uint32Array.from(lod.high, (i) => src[i]), Uint32Array.from(lod.low, (i) => src[i]));
  const ao = occlusion(P, nrm, used, P, F, 22);
  const full2 = { pos: UP, nrm: Float32Array.from({ length: src.length * 3 }, (_, i) => nrm[src[(i / 3) | 0] * 3 + (i % 3)]), ao: src.map((v) => ao[v]), depth: src.map((v) => Math.min(1, depth[v] / 18)), curv: src.map((v) => Math.min(1, Math.max(0, 0.5 + curv[v] * 1.6))) };
  names.forEach((nm, li) => {
    const region = nm === 'unknown' ? 'medial-wall' : byLabel.get(nm);
    if (!region) throw new Error(`No content entry for label ${nm}`);
    const pick = (l) => { const o = []; for (let i = 0; i < l.length; i += 3) if (vreg[l[i]] === li) o.push(l[i], l[i + 1], l[i + 2]); return o; };
    parts.push({ name: `${region}__${side}`, region, side, kind: 'cortex', high: compact(full2, pick(lod.high)), low: compact(full2, pick(lod.low)) });
  });
}

// ---------- deep structures ----------
const merge = (objs) => { const pos = [], idx = []; for (const o of objs) { const b = pos.length / 3; for (const v of o.pos) pos.push(v); for (const i of o.idx) idx.push(i + b); } return { pos: Float32Array.from(pos), idx: Uint32Array.from(idx) }; };
const sub = (n) => loadObj(path.join(DIR.sub, `${n}.obj`));
// Estimated brainstem borders: planes across its long axis, placed at the front edges of the pons bulge.
const AXIS = [0, 0.35, 0.94], PLANES = [-58.1, -32.5];
const along = (p, i) => p[i * 3] * AXIS[0] + p[i * 3 + 1] * AXIS[1] + p[i * 3 + 2] * AXIS[2];
function cutBy(o, level) { // returns [below, above], both closed with a flat cap
  const pos = Array.from(o.pos), lo = [], hi = [], cuts = new Map(), segs = [];
  const d = Float64Array.from({ length: o.pos.length / 3 }, (_, i) => along(o.pos, i) - level || 1e-9);
  const x = (a, b) => { const k = a < b ? a * 4194304 + b : b * 4194304 + a; if (!cuts.has(k)) { const t = d[a] / (d[a] - d[b]); cuts.set(k, pos.length / 3); for (let c = 0; c < 3; c++) pos.push(o.pos[a * 3 + c] + t * (o.pos[b * 3 + c] - o.pos[a * 3 + c])); } return cuts.get(k); };
  for (let i = 0; i < o.idx.length; i += 3) {
    let [a, b, c] = o.idx.subarray(i, i + 3); const s = [d[a] > 0, d[b] > 0, d[c] > 0], up = s.filter(Boolean).length;
    if (up === 0) lo.push(a, b, c); else if (up === 3) hi.push(a, b, c);
    else {
      const odd = up === 1; while ((d[a] > 0) !== odd) [a, b, c] = [b, c, a];
      const ab = x(a, b), ca = x(c, a), A = odd ? hi : lo, B = odd ? lo : hi;
      A.push(a, ab, ca); B.push(ab, b, c, ab, c, ca); segs.push(odd ? [ab, ca] : [ca, ab]);
    }
  }
  const centre = pos.length / 3, cs = [...new Set(segs.flat())];
  for (let k = 0; k < 3; k++) pos.push(cs.reduce((s, v) => s + pos[v * 3 + k], 0) / cs.length);
  for (const [p, q] of segs) { hi.push(p, centre, q); lo.push(p, q, centre); }
  const strip = (list) => { const m = new Map(), p = [], out = list.map((v) => { if (!m.has(v)) { m.set(v, m.size); p.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]); } return m.get(v); }); return { pos: Float32Array.from(p), idx: Uint32Array.from(out) }; };
  return [strip(lo), strip(hi)];
}
const deep = [];
for (const [S, side] of [['Left', 'L'], ['Right', 'R']]) {
  for (const n of ['Accumbens-area', 'Amygdala', 'Caudate', 'Hippocampus', 'Pallidum', 'Putamen', 'Thalamus-Proper', 'VentralDC', 'Cerebellum-White-Matter']) deep.push([byLabel.get(n), side, sub(`${S}-${n}`), 6]);
  deep.push(['lateral-ventricle', side, merge([sub(`${S}-Lateral-Ventricle`), sub(`${S}-Inf-Lat-Vent`)]), 6]);
}
deep.push(['corpus-callosum', 'M', merge(['Anterior', 'Mid_Anterior', 'Central', 'Mid_Posterior', 'Posterior'].map((n) => sub(`CC_${n}`))), 5]);
deep.push(['third-ventricle', 'M', sub('3rd-Ventricle'), 6], ['fourth-ventricle', 'M', sub('4th-Ventricle'), 6]);
{
  const stem = sub('Brain-Stem'); stem.pos = taubin(stem.pos, stem.idx, 8);
  const [medulla, rest] = cutBy(stem, PLANES[0]), [pons, midbrain] = cutBy(rest, PLANES[1]);
  deep.push(['medulla', 'M', medulla, 0], ['pons', 'M', pons, 0], ['midbrain', 'M', midbrain, 0]);
}
for (const [S, side] of [['Left', 'L'], ['Right', 'R']]) deep.push(['cerebellum', side, sub(`${S}-Cerebellum-Cortex`), 8]);

for (const [region, side, o, smooth] of deep) {
  if (smooth) o.pos = taubin(o.pos, o.idx, smooth);
  if (signedVolume(o.pos, o.idx) < 0) for (let i = 0; i < o.idx.length; i += 3) [o.idx[i], o.idx[i + 1]] = [o.idx[i + 1], o.idx[i]];
  let nrm = normalsOf(o.pos, o.idx);
  // The cerebellar cortex keeps its inner wall: cut views need every mesh to be closed.
  const curv = curvatureOf(o.pos, nrm, o.idx), nt = o.idx.length / 3, big = region === 'cerebellum';
  const high = MeshoptSimplifier.simplify(o.idx, o.pos, 3, Math.round(Math.min(nt, big ? 44000 : Math.max(900, nt * 0.5))) * 3, 0.01, ['LockBorder'])[0];
  const low = MeshoptSimplifier.simplify(o.idx, o.pos, 3, Math.round(Math.min(nt, big ? 15000 : Math.max(400, nt * 0.18))) * 3, 0.03, ['LockBorder'])[0];
  const ao = occlusion(o.pos, nrm, usedOf(high, low), o.pos, o.idx, 12);
  const f = { pos: o.pos, nrm, ao, depth: new Float32Array(ao.length), curv: curv.map((c) => Math.min(1, Math.max(0, 0.5 + c * 1.6))) };
  for (const [n, l] of [['high', high], ['low', low]]) { const e = edgeReport(l); if (e) console.log('  ', region, side, n, 'edges not shared by exactly two faces:', e); }
  parts.push({ name: `${region}__${side}`, region, side, kind: 'deep', high: compact(f, high), low: compact(f, low) });
}

// ---------- write ----------
fs.mkdirSync(OUT, { recursive: true });
const S = 0.01, centre = [0, -15, 2]; // 1 unit = 100 mm; scanner (x right, y front, z up) becomes three.js (x right, y up, -z front)
for (const lod of ['high', 'low']) {
  const doc = new Document(), buf = doc.createBuffer(), scene = doc.createScene('brain');
  doc.getRoot().getAsset().copyright = 'Derived from "Brain for Blender" by Anderson M. Winkler, CC BY-SA 3.0, https://brainder.org/research/brain-for-blender/ . This modified model is CC BY-SA 3.0.';
  const mat = doc.createMaterial('tissue'); let tris = 0, verts = 0;
  for (const p of parts) {
    const g = p[lod], n = g.pos.length / 3, pos = new Float32Array(n * 3), nrm = new Float32Array(n * 3), bake = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      pos.set([(g.pos[i * 3] - centre[0]) * S, (g.pos[i * 3 + 2] - centre[2]) * S, -(g.pos[i * 3 + 1] - centre[1]) * S], i * 3);
      nrm.set([g.nrm[i * 3], g.nrm[i * 3 + 2], -g.nrm[i * 3 + 1]], i * 3);
      for (let k = 0; k < 3; k++) bake[i * 4 + k] = Math.round(Math.min(1, Math.max(0, g.bake[i * 3 + k])) * 255);
      bake[i * 4 + 3] = 255;
    }
    const acc = (type, arr, norm = false) => doc.createAccessor().setType(type).setArray(arr).setNormalized(norm).setBuffer(buf);
    const prim = doc.createPrimitive().setIndices(acc('SCALAR', n > 65534 ? g.idx : Uint16Array.from(g.idx))).setAttribute('POSITION', acc('VEC3', pos)).setAttribute('NORMAL', acc('VEC3', nrm)).setAttribute('_BAKE', acc('VEC4', bake, true)).setMaterial(mat);
    scene.addChild(doc.createNode(p.name).setMesh(doc.createMesh(p.name).addPrimitive(prim)).setExtras({ region: p.region, side: p.side, kind: p.kind }));
    tris += g.idx.length / 3; verts += n;
  }
  await doc.transform(reorder({ encoder: MeshoptEncoder, target: 'size' }), quantize({ quantizationVolume: 'scene', quantizePosition: 14, quantizeNormal: 10 }));
  doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
  const io = new NodeIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization]).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
  const file = path.join(OUT, `brain-${lod}.glb`); await io.write(file, doc);
  console.log(lod, 'parts', parts.length, 'triangles', tris, 'vertices', verts, 'file MB', (fs.statSync(file).size / 1e6).toFixed(2));
}
