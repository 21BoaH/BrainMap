import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { MeshBVH } from 'three-mesh-bvh';
import { makeMaterials, makeBackdrop, NATURAL, PULSE, CLIP_ON, familyOf } from './materials.js';
import { Slicer } from './slice.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z), { lerp, clamp, smoothstep, degToRad } = THREE.MathUtils;
// Camera directions, from the brain toward the viewer. Front of the brain is -z.
const VIEWS = { left: V(-1, 0.12, -0.12), right: V(1, 0.12, -0.12), front: V(0.001, 0.1, -1), back: V(0.001, 0.12, 1), top: V(0.001, 1, 0.02), under: V(0.001, -1, -0.12), start: V(-0.82, 0.3, -0.5) };
const CAP_ORDER = ['cerebellum', 'stem', 'white', 'deep', 'nigra', 'fluid']; // order in which cut surfaces are drawn
const LOWER = new Set(['cerebellum', 'cerebellar-white-matter', 'midbrain', 'pons', 'medulla', 'fourth-ventricle']);
// Never visible while the surface is whole, so not worth drawing then.
const INTERIOR = new Set(['hippocampus', 'amygdala', 'caudate', 'putamen', 'pallidum', 'accumbens', 'thalamus', 'lateral-ventricle', 'corpus-callosum', 'substantia-nigra', 'pineal']);
// A content entry can be drawn by more than one mesh.
const MADE_OF = { brainstem: ['midbrain', 'pons', 'medulla'] };
const FADE = 0.45, PIXELS = 3.2e6; // seconds for a dissolve; most pixels ever drawn

export async function createViewer(canvas, { content, onHover, onPick, onProgress, onReveal, onFrame }) {
  const stage = canvas.parentElement;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, stencil: true, alpha: false, powerPreference: 'high-performance' });
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 0.92; renderer.setClearColor('#294d42');
  // Nearest first, so hidden surfaces are rejected before they are shaded. (The default sorts by material before distance.)
  renderer.setOpaqueSort((a, b) => a.renderOrder - b.renderOrder || a.z - b.z || a.id - b.id);
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(30, 1, 0.1, 30);
  const controls = new OrbitControls(camera, canvas);
  Object.assign(controls, { enableDamping: true, dampingFactor: 0.08, minDistance: 0.9, maxDistance: 9, rotateSpeed: 0.75, zoomSpeed: 0.8, panSpeed: 0.6 });
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const coarse = matchMedia('(pointer: coarse)').matches || Math.min(innerWidth, innerHeight) < 600;

  // ---------- load ----------
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const file = coarse ? 'models/brain-low.glb' : 'models/brain-high.glb', size = coarse ? 1654336 : 4179264;
  const atlas = loader.loadAsync('models/atlas-parts.glb').catch((e) => { console.warn('Atlas parts did not load', e); return null; });
  const gltf = await loader.loadAsync(file, (e) => onProgress?.(Math.min(0.98, e.loaded / (e.total || size))));
  const groupColor = new Map(content.groups.map((g) => [g.id, g.color])), entry = new Map(content.regions.map((r) => [r.id, r]));
  const parts = [], brain = new THREE.Group(); scene.add(brain);
  const addMesh = (o) => {
    if (!o.isMesh) return;
    const { region, side, kind, fitted } = o.userData.region ? o.userData : o.parent.userData, geo = o.geometry, src = geo.attributes.position;
    const pos = new Float32Array(src.count * 3), p = V(0, 0, 0); // positions are stored as integers; expand them once
    for (let i = 0; i < src.count; i++) p.fromBufferAttribute(src, i).applyMatrix4(o.matrixWorld).toArray(pos, i * 3);
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.computeBoundingSphere(); geo.computeBoundingBox();
    const fam = familyOf(region) ?? (kind === 'cortex' ? 'cortex' : 'deep');
    const shade = { cortex: 'cortex', cerebellum: 'cerebellum', deep: 'deep', nigra: 'deep', stem: 'deep', white: 'white', wall: 'white', fluid: 'fluid' }[fam];
    const mats = makeMaterials(shade); mats.uniforms.uCrown.value.set(NATURAL[fam][0]); mats.uniforms.uGroove.value.set(NATURAL[fam][1]);
    const group = entry.get(region)?.group; mats.uniforms.uTint.value.set(group ? groupColor.get(group) : '#E8D3C0');
    const mesh = new THREE.Mesh(geo, mats.solid), veil = new THREE.Mesh(geo, mats.ghost), node = new THREE.Group();
    veil.renderOrder = 60; veil.visible = false; node.add(mesh, veil); brain.add(node);
    for (const x of [mesh, veil, node]) x.matrixAutoUpdate = false;
    const c = geo.boundingSphere.center;
    const part = { mesh, veil, node, region, side, kind, fitted: !!fitted, mats, fam, outer: kind === 'cortex' || region === 'cerebellum', inner: INTERIOR.has(region), wall: region === 'medial-wall', mode: 'solid', sel: 0, hov: 0, dim: 0, tint: 0, fade: 1, veilA: 0, delay: 0, gone: false, centre: c, radius: geo.boundingSphere.radius, tree: null };
    part.push = kind === 'cortex' ? c.clone().multiplyScalar(0.75) : c.clone().multiplyScalar(0.35).add(V(0, LOWER.has(region) ? -0.28 : 0, 0));
    mesh.userData.part = part; parts.push(part);
  };
  for (const g of [gltf, await atlas]) if (g) { g.scene.updateMatrixWorld(true); g.scene.traverse(addMesh); }
  const tree = (p) => (p.tree ??= new MeshBVH(p.mesh.geometry)); // lookup trees are built when first needed, or while idle
  const partsOf = (region, side) => parts.filter((p) => (MADE_OF[region] ?? [region]).includes(p.region) && (!side || side === 'B' || p.side === side || p.side === 'M'));
  const slicer = new Slicer(scene, coarse ? 1024 : 2048);
  {
    const of = (fn) => parts.filter(fn).map((p) => p.mesh), one = (f) => of((p) => p.kind !== 'cortex' && p.fam === f).map((m) => [m]);
    slicer.build([
      { shells: ['L', 'R'].map((s) => of((p) => p.kind === 'cortex' && p.side === s)), color: '#DBBFA0', cortex: true },
      { shells: one('cerebellum'), color: '#A06354' }, { shells: one('stem'), color: '#C9A88C' }, { shells: one('white'), color: '#DDC6AA' },
      { shells: one('deep'), color: '#A86F5E' }, { shells: one('nigra'), color: '#4A3129' }, { shells: one('fluid'), color: '#4F7F92' },
      { shells: of((p) => p.kind !== 'cortex').map((x) => [x]), color: '#A86F5E', pick: true },
    ]);
  }
  const backdrop = makeBackdrop(); scene.add(backdrop.mesh);
  // Soft contact shadow, so the brain sits in a place instead of floating.
  const shadow = (() => {
    const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d'), r = g.createRadialGradient(128, 128, 2, 128, 128, 128);
    for (let i = 0; i <= 16; i++) r.addColorStop(i / 16, `rgba(4,15,12,${(0.9 * (1 - i / 16) ** 1.7).toFixed(3)})`);
    g.fillStyle = r; g.fillRect(0, 0, 256, 256);
    const map = new THREE.CanvasTexture(c); map.colorSpace = THREE.SRGBColorSpace;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 2.6), new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, toneMapped: false }));
    m.rotation.x = -Math.PI / 2; m.position.set(0, -0.74, 0.06); m.renderOrder = -1; scene.add(m); return m;
  })();
  // Compile every shader variant before the first frame, so no control ever stutters the first time it is used.
  {
    const warm = new THREE.Group(), p = parts[0]; for (const m of ['solid', 'melt', 'solid2', 'melt2', 'ghost']) warm.add(new THREE.Mesh(p.mesh.geometry, p.mats[m]));
    renderer.setRenderTarget(slicer.target); const cut = renderer.compileAsync(slicer.off, slicer.cam); renderer.setRenderTarget(null); // programs depend on where they draw
    const ready = Promise.all([cut, renderer.compileAsync(warm, camera, scene), renderer.compileAsync(scene, camera)]);
    await Promise.race([ready.catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
  }
  onProgress?.(1);

  // ---------- state ----------
  const state = { cortex: 'solid', hemi: 'both', spread: 0, colors: 'natural', axis: null, pos: 0.5, sel: null, reveal: null };
  let chosen = new Set(), hover = new Set(), tinted = new Set(), anchor = null, anchorPart = null, dismissed = false, pulseAt = -1e9, pending = null, dirty = true, busy = true, tween = null, inset = { l: 0, r: 0, t: 0, b: 0 };
  const wake = () => { busy = true; dirty = true; }; // busy: some part is still easing
  const choose = (sel) => { dismissed = false; state.sel = sel; chosen = new Set(sel ? partsOf(sel.region, sel.side) : []); };

  function modeOf(p, reveal = state.reveal) {
    if (chosen.has(p)) return 'solid';
    const hemi = reveal?.hemi ?? (reveal?.both ? 'both' : state.hemi);
    if (hemi !== 'both' && p.side !== 'M' && p.side !== hemi) return 'hidden';
    const shell = reveal?.ghost ? (state.cortex === 'hidden' ? 'hidden' : 'ghost') : state.cortex;
    if (p.outer && shell !== 'solid') return p.wall ? 'hidden' : shell;
    if (reveal?.lower && LOWER.has(p.region)) return 'ghost';
    if (reveal?.deep) return 'ghost';
    return 'solid';
  }
  // Put a part's current fade (solid) and veil (see-through) amounts on screen.
  function show(p) {
    const u = p.mats.uniforms, two = state.spread > 0 && !state.axis; u.uFade.value = p.fade; u.uVeil.value = p.veilA;
    p.mesh.material = p.fade < 1 || state.axis ? (two ? p.mats.melt2 : p.mats.melt) : (two ? p.mats.solid2 : p.mats.solid);
    p.mesh.visible = p.fade > 0 && !p.gone; p.veil.visible = p.veilA > 0 && p.fade < 0.7 && !p.gone; // the glass layer is hidden behind tissue until most of it has gone
  }
  // Skip what cannot be seen: parts sealed inside a whole brain, and parts entirely on the removed side of a cut.
  let sealed = null;
  function cull() {
    let whole = state.cortex === 'solid' && state.hemi === 'both' && !state.reveal && state.spread === 0;
    if (whole) for (const p of parts) if (p.outer && p.fade < 1) { whole = false; break; }
    if (whole === sealed && !state.axis) return; sealed = whole;
    const n = slicer.plane.normal, d = slicer.plane.constant, box = (b) => Math.max(n.x * b.min.x, n.x * b.max.x) + Math.max(n.y * b.min.y, n.y * b.max.y) + Math.max(n.z * b.min.z, n.z * b.max.z) + d < 0;
    for (const p of parts) { const g = (whole && p.inner) || (!!state.axis && box(p.mesh.geometry.boundingBox)); if (g !== p.gone) { p.gone = g; show(p); } }
  }
  function apply() {
    CLIP_ON.value = state.axis ? 1 : 0;
    if (state.axis) slicer.set(state.axis, state.pos);
    for (const p of parts) {
      p.mode = modeOf(p);
      if (state.axis || reduced.matches) { p.fade = p.mode === 'solid' ? 1 : 0; p.veilA = p.mode === 'ghost' ? 1 : 0; p.delay = 0; }
      p.mats.uniforms.uLift.value = p.mode === 'solid' && p.kind === 'cortex' && (state.reveal?.ghost || state.cortex !== 'solid') ? 1 : 0;
      p.node.position.copy(p.push).multiplyScalar(state.axis ? 0 : state.spread); p.node.updateMatrix(); p.node.matrixWorldNeedsUpdate = true;
      show(p);
    }
    sealed = null; cull();
    slicer.face.visible = !!state.axis;
    if (state.axis) slicer.sync((m) => m.userData.part.mode === 'solid', (m) => chosen.has(m.userData.part));
    onReveal?.(state.reveal); wake();
  }

  // ---------- camera ----------
  const centreAll = V(0, -0.06, 0.02);
  function fly(dir, target, dist, ms = 1100) {
    pending = null; setHover(null);
    const to = { t: target.clone(), s: new THREE.Spherical().setFromVector3(dir.clone().normalize()), d: dist };
    const off = camera.position.clone().sub(controls.target), from = { t: controls.target.clone(), s: new THREE.Spherical().setFromVector3(off), d: off.length() };
    to.s.phi = clamp(to.s.phi, 0.02, Math.PI - 0.02);
    let dt = to.s.theta - from.s.theta; dt -= Math.round(dt / (2 * Math.PI)) * 2 * Math.PI;
    tween = { from, to, dt, start: performance.now(), ms: reduced.matches ? 0 : ms }; dirty = true;
  }
  const sph = new THREE.Spherical();
  function stepTween(now) {
    const k = tween.ms ? clamp((now - tween.start) / tween.ms, 0, 1) : 1, e = k === 1 ? 1 : 1 - Math.pow(2, -9 * k), { from, to, dt } = tween;
    sph.set(lerp(from.d, to.d, e), lerp(from.s.phi, to.s.phi, e), from.s.theta + dt * e);
    controls.target.lerpVectors(from.t, to.t, e); camera.position.setFromSpherical(sph).add(controls.target); camera.lookAt(controls.target);
    if (k === 1) tween = null;
  }
  // Distance at which the whole brain fits the free part of the canvas.
  function fit(radius = 1.02) {
    const w = Math.max(80, stage.clientWidth - inset.l - inset.r), h = Math.max(80, stage.clientHeight - inset.t - inset.b), H = stage.clientHeight;
    return (radius / Math.tan(degToRad(camera.fov / 2))) * Math.max(H / h, H / w);
  }
  const view = (name) => fly(VIEWS[name], centreAll, fit(state.spread ? 1.02 + state.spread * 0.7 : 1.02));

  // ---------- rays ----------
  const local = new THREE.Ray(), tmp = V(0, 0, 0);
  // Nearest hit on one part, closer than `far`. A cheap sphere test rejects most parts before their triangles are looked at.
  function hit(p, o, d, near, far) {
    const px = p.node.position, cx = p.centre.x + px.x - o.x, cy = p.centre.y + px.y - o.y, cz = p.centre.z + px.z - o.z;
    const t = cx * d.x + cy * d.y + cz * d.z, r2 = p.radius * p.radius, c2 = cx * cx + cy * cy + cz * cz;
    if (c2 - t * t > r2 || t + p.radius < near || t - p.radius > far) return Infinity;
    local.origin.copy(o).sub(px); local.direction.copy(d);
    const h = tree(p).raycastFirst(local, THREE.FrontSide, near, far);
    return h ? h.distance : Infinity;
  }
  function samples(list, n = 56) {
    const out = [];
    for (const { mesh } of list) {
      const { position: P, normal: N, _bake: B } = mesh.geometry.attributes, step = Math.max(1, Math.floor(P.count / (n / list.length)));
      for (let i = 0; i < P.count; i += step) out.push({ p: V(0, 0, 0).fromBufferAttribute(P, i), n: V(0, 0, 0).fromBufferAttribute(N, i).normalize(), ao: B ? B.getX(i) : 1 });
    }
    return out;
  }
  const dir = V(0, 0, 0);
  function seenFrom(list, blockers, camPos, pts, minAo = 0.25, seen = null) {
    let ok = 0, n = 0, last = null;
    for (const s of pts) {
      dir.copy(s.p).sub(camPos); const len = dir.length(); dir.divideScalar(len);
      if (dir.dot(s.n) > -0.15 || s.ao < minAo) continue;
      n++;
      let own = Infinity; for (const p of list) own = Math.min(own, hit(p, camPos, dir, 0, Math.min(own, len + 0.01)));
      if (own === Infinity) continue;
      // Anything in front is enough to hide it; whatever hid the previous point is tried first.
      let hidden = last && hit(last, camPos, dir, 0, own) < own;
      if (!hidden) for (const b of blockers) if (b !== last && hit(b, camPos, dir, 0, own) < own) { hidden = true; last = b; break; }
      if (!hidden) { ok++; if (own > len - 0.02) seen?.push(s); } // a label needs the point itself to show, not a nearer fold
    }
    return n < 4 ? 0 : ok / pts.length;
  }

  // ---------- finding hidden parts ----------
  const found = new Map(); // best view per part, so revisiting one costs nothing
  function bestView(region, side, list) {
    const key = `${region}|${side}|${state.hemi}|${state.cortex}`, old = found.get(key); if (old) return old;
    const box = new THREE.Box3(); for (const p of list) box.union(p.mesh.geometry.boundingBox);
    const c = box.getCenter(V(0, 0, 0)), r = box.getSize(V(0, 0, 0)).length() / 2, pts = samples(list), own = new Set(list);
    const target = centreAll.clone().lerp(c, 0.3), dist = fit() * clamp(0.62 + r * 0.5, 0.74, 1), eye = V(0, 0, 0);
    const solids = new Map(), blockersFor = (reveal) => { const k = JSON.stringify(reveal); if (!solids.has(k)) solids.set(k, parts.filter((p) => !own.has(p) && modeOf(p, reveal) === 'solid').sort((a, b) => b.radius - a.radius)); return solids.get(k); };
    const score = (reveal, d, minAo) => seenFrom(list, blockersFor(reveal), eye.copy(target).addScaledVector(d, dist), pts, minAo);
    const s = list[0].side === 'M' ? -1 : list.every((p) => p.side === list[0].side) ? (list[0].side === 'L' ? -1 : 1) : -1;
    const avg = V(0, 0, 0); for (const q of pts) avg.addScaledVector(q.n, q.ao * q.ao); if (avg.length() < 1e-3) avg.set(s, 0.2, -0.3); avg.normalize();
    const out = c.clone().sub(centreAll).normalize();
    const dirs = [avg, out, VIEWS[s < 0 ? 'left' : 'right'], V(s * 0.8, 0.5, 0.4), V(s * 0.7, 0.3, -0.7), VIEWS.back, VIEWS.front, VIEWS.top, VIEWS.under, V(s * 0.6, -0.7, 0.2)].map((d) => d.clone().normalize());
    const inner = [V(-s, 0.08, 0.06), V(-s, 0.3, 0.5), V(-s, 0.2, -0.5), V(-s, -0.55, 0.15)].map((d) => d.normalize());
    const single = side === 'L' || side === 'R' ? side : null, cortical = list[0].kind === 'cortex';
    const ease = (d) => 0.14 * Math.max(0, Math.abs(d.y) - 0.55); // steep angles are harder to read, so they must show clearly more
    const base = state.hemi !== 'both' && (!single || state.hemi !== single) ? { both: true } : null;
    let best = null;
    for (const [reveal, ds] of single ? [[base, dirs], [{ hemi: single }, inner]] : [[base, dirs]]) {
      for (const d of ds) { const f = score(reveal, d), w = f - ease(d); if (!best || w > best.w + 0.02) best = { f, w, d, reveal }; }
      if (best.f >= 0.24) break;
    }
    if (cortical && best.f < 0.4 && c.y < -0.12) for (const d of dirs) { const reveal = { ...(base ?? {}), lower: true }, f = score(reveal, d), w = f - ease(d); if (w > best.w + 0.06) best = { f, w, d, reveal }; }
    if (best.f < (cortical ? 0.085 : 0.24)) {
      // See-through surface: prefer a side view, then whichever angle shows most. If other deep parts still block it, fade them too.
      const lat = V(s * 0.85, 0.24, -0.4).normalize(), g = { ...(base ?? {}), ghost: true };
      const sides = side === 'B' ? [V(0.001, 0.4, -1), V(0.001, 0.5, 1), VIEWS.top.clone(), VIEWS.under.clone()] : [lat, V(s, 0.12, 0.3), V(s * 0.6, 0.35, -0.8), V(s * 0.6, 0.3, 0.8), V(s * 0.5, 0.85, -0.3), V(s * 0.6, -0.55, 0.1)];
      best = sides.map((d, i) => ({ d: d.normalize(), reveal: g, f: score(g, d, 0) - i * 0.01 })).reduce((m, x) => (x.f > m.f ? x : m));
      if (best.f < 0.2) best = { d: side === 'B' ? V(0.12, 0.35, -1).normalize() : lat, reveal: { ...g, deep: true } };
    }
    // Where the label points: a spot of the part that really shows, near the middle of what shows.
    const seen = []; seenFrom(list, blockersFor(best.reveal), eye.copy(target).addScaledVector(best.d, dist), pts, 0, seen);
    const facing = pts.filter((q) => q.n.dot(best.d) > 0.25), pool = seen.length > 2 ? seen : facing.length > 5 ? facing : pts, mid = pool.reduce((m, q) => m.addScaledVector(q.p, 1 / pool.length), V(0, 0, 0));
    const at = pool.reduce((m, q) => (q.p.distanceTo(mid) - q.ao * 0.05 < m.p.distanceTo(mid) - m.ao * 0.05 ? q : m)).p.clone();
    const res = { d: best.d, reveal: best.reveal, at, c, r }; found.set(key, res); return res;
  }
  function focus(region, side) {
    choose({ region, side }); const list = [...chosen];
    if (!list.length) { state.reveal = null; anchor = null; apply(); return false; }
    const v = bestView(region, side, list), open = state.spread < 0.15 && !state.axis;
    anchor = v.at; anchorPart = list[0]; pulseAt = performance.now(); state.reveal = open ? v.reveal : null; apply();
    if (!state.axis) { // keep the cut in view while slicing
      const c = v.c.clone().add(list[0].node.position), s = list[0].side === 'R' ? 1 : -1;
      fly(open ? v.d : c.clone().sub(centreAll).normalize().lerp(V(s, 0.1, 0), 0.5).normalize(), centreAll.clone().lerp(c, 0.3), fit() * clamp(0.62 + v.r * 0.5, 0.74, 1));
    }
    return true;
  }

  // ---------- picking ----------
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), cutPoint = V(0, 0, 0), probe = new THREE.Ray(V(0, 0, 0), V(0.5773, 0.5774, 0.5775).normalize());
  const crossings = (p, point) => { probe.origin.copy(point); return tree(p).raycast(probe, THREE.DoubleSide).length; }; // odd means inside a closed mesh
  function capPick(point) {
    let deep = null;
    for (const p of parts) if (p.mode === 'solid' && p.kind !== 'cortex' && p.mesh.geometry.boundingBox.containsPoint(point) && crossings(p, point) % 2 && (!deep || CAP_ORDER.indexOf(p.fam) >= CAP_ORDER.indexOf(deep.fam))) deep = p; // fitted parts overlap measured ones; report whichever is drawn on top
    if (deep) return deep;
    for (const side of ['L', 'R']) {
      const half = parts.filter((p) => p.mode === 'solid' && p.kind === 'cortex' && p.side === side); let n = 0;
      for (const p of half) n += crossings(p, point);
      if (n % 2 === 0) continue;
      let best = null, bd = 0.032; // only the gray ribbon belongs to a region; white matter in between does not
      for (const p of half) { if (p.wall || p.mesh.geometry.boundingBox.distanceToPoint(point) > bd) continue; const h = tree(p).closestPointToPoint(point, {}, 0, bd); if (h && h.distance < bd) { bd = h.distance; best = p; } }
      return best ?? 'white';
    }
    return null;
  }
  function pick(x, y) {
    const b = stage.getBoundingClientRect();
    ndc.set(((x - b.left) / b.width) * 2 - 1, -((y - b.top) / b.height) * 2 + 1);
    camera.updateMatrixWorld(); ray.setFromCamera(ndc, camera);
    const o = ray.ray.origin, d = ray.ray.direction; let near = 0, far = 50;
    if (state.axis) {
      const p = ray.ray.intersectPlane(slicer.plane, cutPoint);
      if (slicer.plane.distanceToPoint(o) < 0) { if (!p) return null; near = p.distanceTo(o); const c = capPick(p.clone()); if (c) return c === 'white' ? null : c; } else if (p) far = p.distanceTo(o);
    }
    let best = null;
    for (const p of parts) if (p.mode === 'solid' && !p.gone) { const t = hit(p, o, d, near, far); if (t < far) { far = t; best = p; } }
    return best;
  }
  const real = (p) => (p && entry.has(p.region) ? p : null);
  let down = null, moved = false;
  canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, id: e.pointerId }; moved = false; tween = null; });
  canvas.addEventListener('pointermove', (e) => {
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) { moved = true; setHover(null); }
    if (!down && e.pointerType === 'mouse') pending = { x: e.clientX, y: e.clientY };
  }, { passive: true });
  canvas.addEventListener('pointerup', (e) => { if (down && !moved && e.pointerId === down.id && e.button === 0) onPick?.(real(pick(e.clientX, e.clientY))); down = null; });
  canvas.addEventListener('pointercancel', () => { down = null; });
  canvas.addEventListener('pointerleave', () => { pending = null; setHover(null); });
  canvas.addEventListener('wheel', () => { tween = null; }, { passive: true });
  function setHover(p, x, y) {
    if (p ? !hover.has(p) || hover.size > 1 : hover.size) { hover = new Set(p ? [p] : []); wake(); }
    const cur = p ? 'pointer' : ''; if (canvas.style.cursor !== cur) canvas.style.cursor = cur;
    onHover?.(p, x, y);
  }

  // In a cut view the label points at the cut face of the part: the middle of its points that lie near the plane.
  let cutKey = '', cutAt = null;
  function cutAnchor() {
    const k = `${state.sel.region}|${state.sel.side}|${state.axis}|${state.pos}`; if (k === cutKey) return cutAt; cutKey = k;
    const near = [], list = [...chosen], first = list.filter((x) => x.side === list[0].side);
    for (const { mesh } of first) { const P = mesh.geometry.attributes.position, step = Math.max(1, Math.floor(P.count / 1200)); for (let i = 0; i < P.count; i += step) if (Math.abs(slicer.plane.distanceToPoint(tmp.fromBufferAttribute(P, i))) < 0.025) near.push(tmp.clone()); }
    if (!near.length) return (cutAt = { on: false, point: null });
    const mid = near.reduce((m, q) => m.addScaledVector(q, 1 / near.length), V(0, 0, 0)), solid = first[0].kind !== 'cortex';
    const at = solid ? mid : near.reduce((m, q) => (q.distanceToSquared(mid) < m.distanceToSquared(mid) ? q : m));
    return (cutAt = { on: true, point: slicer.plane.projectPoint(at, V(0, 0, 0)) });
  }
  let hiddenAt = -1e9, hidden = false; const ap = V(0, 0, 0), aq = V(0, 0, 0), ac = V(0, 0, 0);
  // Screen position of the selected part's label point, and whether something solid is in front of it.
  function anchorNow() {
    if (!anchor || !state.sel) return null;
    const cut = state.axis ? cutAnchor() : null; if (cut?.point) ap.copy(cut.point); else ap.copy(anchor).add(anchorPart.node.position);
    aq.copy(ap).project(camera); if (aq.z > 1) return null;
    const now = performance.now();
    if (state.axis) hidden = !cut.on;
    else if (now - hiddenAt > 140) { hiddenAt = now; dir.copy(ap).sub(camera.position); const len = dir.length() - 0.03; dir.normalize(); hidden = parts.some((x) => x.mode === 'solid' && !x.gone && !chosen.has(x) && hit(x, camera.position, dir, 0, len) < len); }
    ac.copy(centreAll).project(camera); const W = stage.clientWidth, H = stage.clientHeight;
    return { x: (aq.x + 1) / 2 * W, y: (1 - aq.y) / 2 * H, cx: (ac.x + 1) / 2 * W, cy: (1 - ac.y) / 2 * H, hidden };
  }

  // ---------- drawing ----------
  // The canvas never changes size while things move. When a machine cannot keep up, the picture is drawn into a corner
  // of it and the browser stretches that corner back over the stage. At rest one full-quality frame is drawn.
  let slidAt = -1e9, W = 0, H = 0, lastFit = 0, scale = 1, drawn = 0, movedAt = -1e9, slow = 14;
  function draw(s) {
    if (s !== drawn) {
      drawn = s; canvas.style.transform = s === 1 ? '' : `scale(${1 / s})`;
      renderer.setViewport(0, 0, W * s, H * s); // the rest of the canvas is cleared to the wall color, so no seam shows at the edge
    }
    const up = camera.position.y - controls.target.y, dist = camera.position.distanceTo(controls.target);
    shadow.material.opacity = smoothstep(up / dist, -0.02, 0.22) * 0.9; shadow.visible = shadow.material.opacity > 0.01;
    shadow.position.y = -0.74 - state.spread * 0.5; shadow.scale.setScalar(1 + state.spread * 0.7);
    renderer.render(scene, camera);
  }
  function resize() {
    W = stage.clientWidth; H = stage.clientHeight; if (!W || !H) return;
    renderer.setPixelRatio(Math.min(devicePixelRatio, coarse ? 1.75 : 2, Math.sqrt(PIXELS / (W * H)))); renderer.setSize(W, H, false); drawn = 0;
    const now = fit(); if (lastFit) { const k = now / lastFit; camera.position.sub(controls.target).multiplyScalar(k).add(controls.target); if (tween) { tween.from.d *= k; tween.to.d *= k; } } lastFit = now; // keep the brain the same relative size
    camera.aspect = W / H; camera.setViewOffset(W, H, (inset.r - inset.l) / 2, (inset.b - inset.t) / 2, W, H); camera.updateProjectionMatrix();
    backdrop.uniforms.uScale.value = clamp((H - inset.b + 92) / H, 0.5, 1); dirty = true;
  }
  new ResizeObserver(resize).observe(stage); controls.addEventListener('change', () => { movedAt = performance.now(); dirty = true; });

  let last = performance.now(), wasMoving = false;
  // Ease a part's highlight toward its targets. Returns true while it is still on the way.
  function settle(p, k) {
    const u = p.mats.uniforms, on = chosen.has(p), group = state.colors === 'group';
    const a = step(p, 'sel', on ? 1 : 0, k, u.uSel), b = step(p, 'hov', !on && hover.has(p) ? 1 : 0, k, u.uHover), c = step(p, 'dim', !on && chosen.size ? 1 : 0, k, u.uDim), d = step(p, 'tint', p.wall ? 0 : group ? 0.78 : tinted.has(p) ? 0.62 : 0, k, u.uTintAmt);
    return a || b || c || d;
  }
  function step(p, key, to, k, uniform) {
    if (p[key] === to) return false;
    const v = p[key] + (to - p[key]) * k; p[key] = Math.abs(to - v) < 0.01 ? to : v; uniform.value = p[key]; return p[key] !== to;
  }
  function frame(now) {
    const gap = now - last, dt = Math.min(0.05, gap / 1000); last = now;
    if (tween) { stepTween(now); dirty = true; } else controls.update(dt);
    if (pending && !tween && !down) { const q = pending; pending = null; setHover(real(pick(q.x, q.y)), q.x, q.y); }
    let fading = false;
    if (busy) {
      const k = reduced.matches ? 1 : 1 - Math.exp(-dt * 12), lap = Math.min(1, gap / 1000); let more = false;
      for (const p of parts) {
        const solid = p.mode === 'solid' ? 1 : 0, veil = p.mode === 'ghost' ? 1 : 0;
        if (p.fade !== solid || p.veilA !== veil) {
          fading = more = true;
          if (p.delay > 0) p.delay -= lap;
          else { const d = lap / FADE; p.fade = solid > p.fade ? Math.min(1, p.fade + d) : Math.max(solid, p.fade - d); p.veilA = veil > p.veilA ? Math.min(1, p.veilA + d) : Math.max(veil, p.veilA - d); }
          show(p);
        }
        if (settle(p, k)) more = true;
      }
      dirty = true; busy = more; cull();
    }
    const pulse = reduced.matches ? 0 : Math.max(0, 1 - (now - pulseAt) / 900) ** 2; if (pulse !== PULSE.value) { PULSE.value = pulse; dirty = true; }
    const moving = !!tween || fading || performance.now() - movedAt < 150;
    if (moving && wasMoving && gap < 250) { // longer gaps mean a paused tab, not a slow machine
      slow += (gap - slow) * 0.2;
      if (slow > 21 && scale > 0.5) { scale = Math.max(0.5, scale * 0.9); slow = 17; } else if (slow < 17.5 && scale < 1) scale = Math.min(1, scale * 1.01);
    }
    if (state.axis && slicer.part < 1 && now - slidAt >= 160) dirty = true; // sharpen the cut face once the slider rests
    const s = moving ? Math.round((fading ? Math.min(scale, 0.75) : scale) * 40) / 40 : 1; if (s !== drawn) dirty = true; wasMoving = moving;
    if (dirty) { dirty = false; if (state.axis) slicer.update(renderer, now - slidAt < 160); draw(s); onFrame?.(); }
  }
  renderer.setAnimationLoop(frame);

  // Build the remaining lookup trees a few at a time while the browser is idle.
  {
    const todo = [...parts], idle = window.requestIdleCallback ?? ((f) => setTimeout(() => f({ timeRemaining: () => 6 }), 30));
    const work = (t) => { while (todo.length && t.timeRemaining() > 4) tree(todo.shift()); if (todo.length) idle(work); };
    idle(work);
  }

  camera.position.copy(V(0.5, 0.35, -1).normalize().multiplyScalar(5)); controls.target.copy(centreAll); camera.lookAt(centreAll); resize(); apply();
  return {
    state, parts, renderer, scene, camera, frame, found,
    setInset(i) { inset = i; resize(); },
    intro() {
      if (!reduced.matches) for (const p of parts) if (p.outer && !p.wall) { p.fade = 0; p.veilA = 1; p.delay = 0.35 + ((p.centre.z + 0.85) / 1.7) * 0.9; show(p); } // glass first, then tissue, front to back
      sealed = null; cull(); wake();
      camera.position.copy(V(0.35, 0.22, -1).normalize().multiplyScalar(fit() * 1.15)).add(centreAll); camera.lookAt(centreAll); fly(VIEWS.start, centreAll, fit(), 2200);
    },
    view, focus, pick, hasMesh: (region) => partsOf(region).length > 0, isFitted: (region) => partsOf(region).some((p) => p.fitted), sidesOf: (region) => [...new Set(partsOf(region).map((p) => p.side))],
    clear() { choose(null); state.reveal = null; anchor = null; apply(); },
    unreveal() { state.reveal = null; dismissed = true; apply(); },
    async set(change) {
      if (change.axis) { await slicer.ready(); change.spread = 0; }
      const had = state.axis, opened = () => !!state.axis || state.spread >= 0.15, before = opened(); Object.assign(state, change);
      // A cut or a spread shows hidden parts by itself. When it ends, show the chosen part again, unless that was dismissed.
      if (opened() && !before) state.reveal = null;
      else if (before && !opened() && chosen.size && !dismissed) {
        const list = [...chosen], v = bestView(state.sel.region, state.sel.side, list); state.reveal = v.reveal;
        if (had && !('spread' in change)) fly(v.d, centreAll.clone().lerp(v.c, 0.3), fit() * clamp(0.62 + v.r * 0.5, 0.74, 1));
      }
      if (change.axis && change.axis !== had) { state.reveal = null; fly({ x: V(1, 0.14, -0.2), y: V(-0.25, 1, -0.4), z: V(-0.28, 0.2, -1) }[change.axis], centreAll, fit()); }
      if ('pos' in change || 'spread' in change) movedAt = performance.now();
      if ('pos' in change) slidAt = movedAt;
      apply();
    },
    reset() { Object.assign(state, { cortex: 'solid', hemi: 'both', spread: 0, colors: 'natural', axis: null, pos: 0.5, reveal: null }); choose(null); anchor = null; apply(); view('start'); },
    anchor: anchorNow,
    // The six directions as seen from the camera, for the compass.
    axes: (() => {
      const out = [['F', V(0, 0, -1), 'front'], ['B', V(0, 0, 1), 'back'], ['L', V(-1, 0, 0), 'left'], ['R', V(1, 0, 0), 'right'], ['T', V(0, 1, 0), 'top'], ['U', V(0, -1, 0), 'under']].map(([k, v, name]) => ({ k, name, v, x: 0, y: 0, z: 0 })), q = new THREE.Quaternion();
      return () => { q.copy(camera.quaternion).invert(); for (const a of out) { tmp.copy(a.v).applyQuaternion(q); a.x = tmp.x; a.y = tmp.y; a.z = tmp.z; } return out; };
    })(),
    setHoverRegions(ids, asGroup = false) { const set = new Set(ids.flatMap((id) => partsOf(id))); hover = asGroup ? new Set() : set; tinted = asGroup ? set : new Set(); wake(); },
  };
}
