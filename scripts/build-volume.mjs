// Builds public/models/cortex-distance.bin.gz: distance (mm x 32, capped at 255) from each voxel to the cortical surface.
// The slice view uses it to draw a gray-matter ribbon of estimated thickness.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = path.resolve(import.meta.dirname, '..');
const SRC = path.resolve(process.argv[2] ?? path.join(ROOT, 'source', 'extracted'));
const dir = [path.join(SRC, 'pial_DK_obj', 'x', 'pial_DK_obj'), path.join(SRC, 'pial_DK_obj')].find((p) => fs.existsSync(p));
const H = 1.2, o = [-76, -106, -64], dim = [128, 152, 110], [nx, ny, nz] = dim;
const d = new Float64Array(nx * ny * nz).fill(1e12);

for (const f of fs.readdirSync(dir)) {
  if (f.includes('unknown')) continue; // the medial wall is not cortex
  const v = [], t = [];
  for (const l of fs.readFileSync(path.join(dir, f), 'utf8').split('\n')) {
    if (l.startsWith('v ')) v.push(l.trim().split(/\s+/).slice(1, 4).map(Number));
    else if (l.startsWith('f ')) t.push(l.trim().split(/\s+/).slice(1, 4).map((x) => parseInt(x) - 1));
  }
  for (const [a, b, c] of t) for (let u = 0; u <= 3; u++) for (let w = 0; w <= 3 - u; w++) {
    const s = u / 3, q = w / 3, r = 1 - s - q;
    const i = [0, 1, 2].map((k) => Math.round((v[a][k] * r + v[b][k] * s + v[c][k] * q - o[k]) / H));
    if (i.every((x, k) => x >= 0 && x < dim[k])) d[(i[2] * ny + i[1]) * nx + i[0]] = 0;
  }
}

// Exact Euclidean distance transform, one axis at a time.
const n = Math.max(...dim), f = new Float64Array(n), vv = new Int32Array(n), z = new Float64Array(n + 1);
const line = (start, stride, len) => {
  for (let i = 0; i < len; i++) f[i] = d[start + i * stride];
  let k = 0; vv[0] = 0; z[0] = -1e12; z[1] = 1e12;
  for (let q = 1; q < len; q++) {
    let s;
    do { const r = vv[k]; s = (f[q] + q * q - f[r] - r * r) / (2 * q - 2 * r); } while (s <= z[k] && --k > -1);
    k++; vv[k] = q; z[k] = s; z[k + 1] = 1e12;
  }
  k = 0;
  for (let q = 0; q < len; q++) { while (z[k + 1] < q) k++; d[start + q * stride] = (q - vv[k]) ** 2 + f[vv[k]]; }
};
for (let c = 0; c < nz; c++) for (let b = 0; b < ny; b++) line((c * ny + b) * nx, 1, nx);
for (let c = 0; c < nz; c++) for (let a = 0; a < nx; a++) line(c * ny * nx + a, nx, ny);
for (let b = 0; b < ny; b++) for (let a = 0; a < nx; a++) line(b * nx + a, nx * ny, nz);

const out = Uint8Array.from(d, (x) => Math.min(255, Math.sqrt(x) * H * 32));
const gz = zlib.gzipSync(out, { level: 9 });
fs.writeFileSync(path.join(ROOT, 'public', 'models', 'cortex-distance.bin.gz'), gz);
console.log('voxels', out.length, 'gz KB', (gz.length / 1024).toFixed(0));
