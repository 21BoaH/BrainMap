// Copies the three.js modules and the content files into public/, so public/ can be hosted as plain static files.
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..'), nm = path.join(ROOT, 'node_modules'), out = path.join(ROOT, 'public', 'vendor');
fs.rmSync(out, { recursive: true, force: true });
const cp = (from, to) => { const t = path.join(out, to); fs.mkdirSync(path.dirname(t), { recursive: true }); fs.copyFileSync(path.join(nm, from), t); };

for (const f of ['three.module.js', 'three.core.js']) cp(`three/build/${f}`, `three/${f}`);
for (const f of ['controls/OrbitControls.js', 'loaders/GLTFLoader.js', 'utils/BufferGeometryUtils.js', 'utils/SkeletonUtils.js', 'libs/meshopt_decoder.module.js']) cp(`three/examples/jsm/${f}`, `three/addons/${f}`);
cp('three-mesh-bvh/build/index.module.js', 'three-mesh-bvh.js');
cp('three/LICENSE', 'three/LICENSE');
cp('three-mesh-bvh/LICENSE', 'three-mesh-bvh.LICENSE');

fs.mkdirSync(path.join(ROOT, 'public', 'data'), { recursive: true });
for (const f of ['regions.json', 'tours.json']) fs.copyFileSync(path.join(ROOT, 'research', f), path.join(ROOT, 'public', 'data', f));
console.log('assets copied');
