const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const phone = matchMedia('(max-width: 760px)'), sheetMode = matchMedia('(max-width: 1023px)');
const sideways = matchMedia('(max-height: 520px) and (min-width: 600px) and (max-width: 1023px)');
const oneAtATime = () => phone.matches || sideways.matches; // the sheet shows either the list or the info
const touch = matchMedia('(pointer: coarse)').matches, calm = matchMedia('(prefers-reduced-motion: reduce)');
const SIDE = { L: 'left side', R: 'right side', M: '', B: 'both sides' };
const icon = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
const CLOSE = icon('m6 6 12 12M18 6 6 18'), ARROW = icon('M5 12h14m-6-6 6 6-6 6'), CHEVRON = icon('m9 6 6 6-6 6');
const CONFIDENCE = { established: [3, 'Main role is well established.'], mixed: [2, 'Main role is agreed. The wider role is still being studied.'], debated: [1, 'Researchers do not agree on exactly what this part does.'] };
const REVIEW = { 'cross-checked': 'Identity and main role checked against an independent summary.', 'partly-checked': 'Location or general role checked. The specific functions are not yet confirmed.', 'needs-source': 'Not yet checked against a source.' };
const ASKS = [['Where do new memories form?', 'hippocampus', 'L'], ['What moves my hand?', 'precentral', 'L'], ['What keeps me breathing?', 'medulla', 'M'], ['Where does sight arrive?', 'pericalcarine', 'L'], ['What helps me know a face?', 'fusiform', 'R'], ['What keeps me steady?', 'cerebellum', 'B']];

const [content, tourData] = await Promise.all(['data/regions.json', 'data/tours.json'].map((u) => fetch(u).then((r) => r.json())));
const regions = new Map(content.regions.map((r) => [r.id, r])), groups = new Map(content.groups.map((g) => [g.id, g]));
const inGroup = (id) => content.regions.filter((r) => r.group === id);
let viewer = null, selected = null, tour = null, tab = 'start';

// ---------- list (built once, then only updated, so keyboard focus is never lost) ----------
const openGroups = new Set();
$('list').innerHTML = content.groups.map((g) => `<div class="grp" data-group="${g.id}"><h2><button class="grp-btn" aria-expanded="false" style="--c:${g.color}"><i></i>${esc(g.name)}<em></em>${CHEVRON}</button></h2><div class="kids" hidden>${inGroup(g.id).map((r) => `<button class="part" data-id="${r.id}">${esc(r.name)}<small>${esc(r.plain)}<span class="none" hidden>. No 3D shape yet</span></small></button>`).join('')}</div></div>`).join('') + '<p class="empty" hidden>No part matches. Try a simpler word, such as "vision" or "movement".</p>';
function updateList() {
  const words = $('search').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  let total = 0;
  for (const el of $('list').querySelectorAll('.grp')) {
    const g = groups.get(el.dataset.group); let n = 0;
    for (const b of el.querySelectorAll('.part')) {
      const r = regions.get(b.dataset.id), t = [r.name, r.plain, r.does, r.everyday, g.name].join(' ').toLowerCase(), hit = words.every((w) => t.includes(w));
      b.hidden = !hit; n += hit; b.querySelector('.none').hidden = !viewer || viewer.hasMesh(r.id);
      if (selected?.region === r.id) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
    }
    const show = words.length ? n > 0 : openGroups.has(g.id), btn = el.querySelector('.grp-btn');
    el.hidden = !n; btn.setAttribute('aria-expanded', String(show)); el.querySelector('.kids').hidden = !show; btn.querySelector('em').textContent = n; total += n;
  }
  $('list').querySelector('.empty').hidden = total > 0;
  $('count').textContent = words.length ? `${total} ${total === 1 ? 'part' : 'parts'} found` : '';
}
$('search').addEventListener('input', updateList);
$('search').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('list').querySelector('.part:not([hidden])')?.click(); });
$('list').addEventListener('click', (e) => {
  const g = e.target.closest('.grp-btn'), b = e.target.closest('.part');
  if (g) { const id = g.closest('.grp').dataset.group; if (openGroups.has(id)) openGroups.delete(id); else openGroups.add(id); updateList(); }
  if (b) { endTour(); select(b.dataset.id); if (oneAtATime()) setTab('info'); }
});
$('list').addEventListener('pointerover', (e) => {
  if (e.pointerType !== 'mouse') return;
  const b = e.target.closest('.part'), g = e.target.closest('.grp-btn');
  viewer?.setHoverRegions(b ? [b.dataset.id] : g ? inGroup(g.closest('.grp').dataset.group).map((r) => r.id) : [], !b);
});
$('list').addEventListener('pointerleave', () => viewer?.setHoverRegions([]));

// ---------- panel ----------
const sourcesHtml = (ids) => ids.length ? `<ul>${ids.map((id) => { const s = content.sources[id]; return `<li><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.cite)}</a></li>`; }).join('')}</ul>` : '';
const seg = (name, label, opts, value, cls = '') => `<div class="seg ${cls}" role="group" aria-label="${label}">${opts.map(([v, t]) => `<button data-${name}="${v}" aria-pressed="${v === value}">${t}</button>`).join('')}</div>`;

// Part names mentioned in "Connects to" become links. Only unambiguous names are listed.
const NAMES = [['premotor cortex', 'caudal-middle-frontal'], ['motor cortex', 'precentral'], ['primary visual cortex', 'pericalcarine'], ['touch cortex', 'postcentral'], ['auditory cortex', 'transverse-temporal'], ['dorsolateral prefrontal cortex', 'rostral-middle-frontal'], ['posterior cingulate', 'posterior-cingulate'], ['superior temporal gyrus', 'superior-temporal'], ['superior temporal cortex', 'superior-temporal'], ['middle temporal gyrus', 'middle-temporal'], ['inferior temporal cortex', 'inferior-temporal'], ['inferior temporal gyrus', 'inferior-temporal'], ['fusiform gyrus', 'fusiform'], ['temporal pole', 'temporal-pole'], ['entorhinal cortex', 'entorhinal'], ['parahippocampal gyrus', 'parahippocampal'], ['supramarginal gyrus', 'supramarginal'], ['angular gyrus', 'inferior-parietal'], ['precuneus', 'precuneus'], ['insula', 'insula'], ['hippocampus', 'hippocampus'], ['amygdala', 'amygdala'], ['putamen', 'putamen'], ['caudate', 'caudate'], ['globus pallidus', 'pallidum'], ['nucleus accumbens', 'accumbens'], ['substantia nigra', 'substantia-nigra'], ['hypothalamus', 'hypothalamus'], ['thalamus', 'thalamus'], ['pituitary', 'pituitary'], ['cerebellum', 'cerebellum'], ['brainstem', 'brainstem'], ['midbrain', 'midbrain'], ['pons', 'pons'], ['medulla', 'medulla'], ['third ventricle', 'third-ventricle'], ['fourth ventricle', 'fourth-ventricle'], ['lateral ventricles', 'lateral-ventricle']];
const NAME_RE = new RegExp(`\\b(${NAMES.map(([n]) => n).sort((a, b) => b.length - a.length).join('|')})\\b`, 'gi'), NAME_ID = new Map(NAMES);
const linked = (text, self) => esc(text).replace(NAME_RE, (m) => { const id = NAME_ID.get(m.toLowerCase()); return id === self ? m : `<a class="link" href="#part=${id}&side=${selected?.side ?? 'L'}">${m}</a>`; });
// Emphasize the figures in a fact.
const figures = (t) => esc(t).replace(/(about )?\b(\d[\d.,]*%?( billion)?)(?=[\s.,])/g, (m, a, n) => `${a ?? ''}<strong>${n}</strong>`);

function overviewHtml() {
  const o = content.overview;
  const body = {
    start: `<div class="asks">${ASKS.map(([q, id, s]) => `<button data-go="${id}" data-goside="${s}">${q}${ARROW}</button>`).join('')}</div>`,
    how: `<div class="more">${o.howItWorks.map((x) => `<h3>${esc(x.title)}</h3><p>${esc(x.text)}</p>`).join('')}<h3>In numbers</h3>${o.facts.map((f) => `<p>${figures(f.text)}</p>`).join('')}</div>`,
    tours: `<div class="tours">${tourData.tours.map((t) => `<button data-tour="${t.id}"><b>${esc(t.title)}</b><span>${t.steps.length} stops, from the ${regions.get(t.steps[0].region).name.toLowerCase()} to the ${regions.get(t.steps.at(-1).region).name.toLowerCase()}</span></button>`).join('')}</div><p class="hint" style="margin-top:16px">${esc(tourData.note)}</p>`,
    myths: o.myths.map((m) => `<div class="myth"><p>${esc(m.myth)}</p><p>${esc(m.fact)}</p></div>`).join(''),
    about: `<div class="more"><h3>The model</h3><p>One real person's brain, measured by MRI. Built from <a href="https://brainder.org/research/brain-for-blender/" target="_blank" rel="noopener">Brain for Blender</a> by Anderson M. Winkler, <a href="https://creativecommons.org/licenses/by-sa/3.0/" target="_blank" rel="noopener">CC BY-SA 3.0</a>. This modified model carries the same license.</p><p>The hypothalamus, pineal gland, optic chiasm and substantia nigra are adapted from the <a href="https://cdn.humanatlas.io/digital-objects/ref-organ/brain-female/v1.4/" target="_blank" rel="noopener">Human Reference Atlas female brain, v1.4</a> by Kristen Browne and Heidi Schlehlein, <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>. They were fitted to this brain, smoothed and remeshed. That atlas builds on the <a href="https://community.brain-map.org/t/allen-human-reference-atlas-3d-2020-new/405" target="_blank" rel="noopener">Allen Human Reference Atlas, 3D, 2020</a> by Ding and colleagues, RRID:SCR_017764. Image credit: Allen Institute.</p>
      <h3>What is not measured</h3><p>The colors, small surface vessels, fine grain and the thin folds of the cerebellum are drawn for realism. The borders between midbrain, pons and medulla are estimated from the shape. The four fitted parts above are approximate: in tests, similar structures landed about 4 to 6 mm from their true center. In cut views the gray ribbon has an estimated thickness.</p>
      <h3>The text</h3><p>A draft for general learning. No expert has reviewed it yet. ${esc(content.meta.disclaimer)}</p>
      <h3>Region map</h3><p>Desikan and colleagues, 2006: 34 regions on each side, following the folds. Other maps divide the cortex differently.</p></div>`,
  }[tab];
  return `<h2>The human brain</h2><p class="lead">${touch ? 'Tap any part to see what it does. Drag to turn, pinch to move closer.' : 'Click any part to see what it does. Drag to turn, scroll to move closer.'}</p>
    ${seg('tab', 'Topics', [['start', 'Start'], ['how', 'Basics'], ['tours', 'Tours'], ['myths', 'Myths'], ['about', 'About']], tab, 'tabs')}${body}`;
}
function regionHtml(r, side) {
  const has = !viewer || viewer.hasMesh(r.id), sides = viewer?.sidesOf(r.id) ?? [], g = groups.get(r.group), mates = inGroup(r.group), at = mates.indexOf(r);
  const facts = [['Where it is', esc(r.where)], ['How it works', esc(r.how)], ['Connects to', linked(r.connects, r.id)], ['If it is damaged', esc(r.damage)]];
  const t = tour ? tourData.tours.find((x) => x.id === tour.id) : null, [level, sure] = CONFIDENCE[r.confidence];
  const prev = mates[(at - 1 + mates.length) % mates.length], next = mates[(at + 1) % mates.length];
  return `${t ? `<div class="tourbar"><div class="steps" aria-hidden="true">${t.steps.map((_, i) => `<i${i <= tour.i ? ' class="y"' : ''}></i>`).join('')}</div><p>${esc(t.steps[tour.i].text)}</p><small>${esc(t.title)}, stop ${tour.i + 1} of ${t.steps.length}</small><div class="row"><button class="btn" data-step="-1"${tour.i ? '' : ' disabled'}>Back</button>${tour.i < t.steps.length - 1 ? '<button class="btn go" data-step="1">Next</button>' : ''}<button class="btn" data-step="end">End tour</button></div></div>` : ''}
    <div class="top"><div><h2>${esc(r.name)}</h2><p class="plain"><b style="--c:${g.color}">${esc(g.name)}</b>${esc(r.plain)}</p></div><button class="close" id="closePanel" aria-label="Close ${esc(r.name)}">${CLOSE}</button></div>
    ${sides.length > 1 && !sides.includes('M') ? `<div class="sides">${seg('side', 'Side shown', [['L', 'Left'], ['R', 'Right'], ['B', 'Both']], side)}</div>` : ''}
    <p class="lead">${esc(r.does)}</p>
    <div class="daily"><h3>In daily life</h3><p>${esc(r.everyday)}</p></div>
    ${has ? '' : '<p class="callout">This part has no 3D shape in the model yet, so it cannot be highlighted.</p>'}
    <dl class="facts">${facts.map(([h, p]) => `<div><dt>${h}</dt><dd>${p}</dd></div>`).join('')}</dl>
    ${r.note ? `<p class="callout">${esc(r.note)}</p>` : ''}
    ${viewer?.isFitted(r.id) ? '<p class="callout">Approximate. This shape comes from an averaged atlas brain fitted to this one. Its position may be off by about 4 to 6 mm.</p>' : ''}
    ${['midbrain', 'pons', 'medulla'].includes(r.id) ? '<p class="callout">The borders of this part are estimated from the shape of the brainstem.</p>' : ''}
    <div class="trust"><p class="sure"><span aria-hidden="true">${[1, 2, 3].map((i) => `<i${i <= level ? ' class="y"' : ''}></i>`).join('')}</span>${sure}</p><p style="margin-top:8px">${REVIEW[r.review]}</p>${r.sources.length ? `<details><summary>Sources</summary><div>${sourcesHtml(r.sources)}</div></details>` : ''}<p style="margin-top:8px">${esc(content.meta.disclaimer)}</p></div>
    ${!t && mates.length > 1 ? `<div class="nextup"><button data-go="${prev.id}"><span>Previous</span>${esc(prev.name)}</button><button data-go="${next.id}"><span>Next</span>${esc(next.name)}</button></div>` : ''}`;
}
function renderPanel() {
  $('panel').innerHTML = `<div class="swap">${selected ? regionHtml(regions.get(selected.region), selected.side) : overviewHtml()}</div>`;
  $('panel').scrollTop = 0;
}
$('panel').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const d = b.dataset, refocus = (s) => $('panel').querySelector(s)?.focus({ preventScroll: true });
  if (b.id === 'closePanel') { endTour(); deselect(); $('panel').focus({ preventScroll: true }); }
  else if (d.tab) { tab = d.tab; renderPanel(); refocus(`[data-tab="${tab}"]`); }
  else if (d.go) { endTour(); select(d.go, d.goside ?? selected?.side); $('panel').focus({ preventScroll: true }); }
  else if (d.side) { select(selected.region, d.side); refocus(`[data-side="${d.side}"]`); }
  else if (d.tour) { tour = { id: d.tour, i: 0 }; step(); refocus('[data-step="1"]'); }
  else if (d.step === 'end') { endTour(); tab = 'tours'; deselect(); refocus('[data-tab="tours"]'); }
  else if (d.step) { tour.i += Number(d.step); step(); refocus(`[data-step="${d.step}"]:not(:disabled)`) ?? refocus('[data-step]:not(:disabled)'); }
});
function step() { const s = tourData.tours.find((x) => x.id === tour.id).steps[tour.i]; select(s.region, s.side); }
function endTour() { tour = null; }

// ---------- selection ----------
function select(region, side) {
  if (!regions.has(region)) return;
  const r = regions.get(region), sides = viewer?.sidesOf(region) ?? [];
  side = sides.includes('M') ? 'M' : side && side !== 'M' ? side : 'L';
  selected = { region, side }; openGroups.clear(); openGroups.add(r.group);
  viewer?.focus(region, side);
  const where = SIDE[side] ?? ''; $('label').innerHTML = `${esc(r.name)}${where ? `<span>${where}</span>` : ''}`; labelWidth = 0;
  renderPanel(); updateList();
  if (!oneAtATime()) $('list').querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', behavior: calm.matches ? 'auto' : 'smooth' });
  $('live').textContent = `Showing ${r.name}${where ? `, ${where}` : ''}`;
  history.replaceState(null, '', `#part=${region}&side=${side}`);
  document.title = `${r.name} | Brain Explorer`;
}
function deselect() {
  selected = null; viewer?.clear(); renderPanel(); updateList(); $('live').textContent = '';
  history.replaceState(null, '', location.pathname + location.search); document.title = 'Brain Explorer';
}
function fromHash() { const h = new URLSearchParams(location.hash.slice(1)); if (regions.has(h.get('part'))) { select(h.get('part'), h.get('side')); return true; } return false; }
addEventListener('hashchange', () => { endTour(); if (fromHash()) $('panel').focus({ preventScroll: true }); else if (selected) deselect(); });

// ---------- dock ----------
let open = null;
const st = () => viewer?.state ?? {};
const slider = (id, v, label, off) => `<input type="range" id="${id}" min="0" max="1" step="0.005" value="${v}" style="--v:${v * 100}%" aria-label="${label}"${off ? ' disabled' : ''}>`;
function trayHtml(id) {
  const s = st();
  if (id === 'view') return `<div class="field"><span>Look from</span>${seg('view', 'Look from', [['left', 'Left'], ['right', 'Right'], ['front', 'Front'], ['back', 'Back'], ['top', 'Top'], ['under', 'Under']])}</div>`;
  if (id === 'layers') return `<div class="field"><span>Surface</span>${seg('cortex', 'Surface', [['solid', 'Solid'], ['ghost', 'See-through'], ['hidden', 'Hidden']], s.cortex)}</div><div class="field"><span>Half</span>${seg('hemi', 'Half shown', [['both', 'Both'], ['L', 'Left'], ['R', 'Right']], s.hemi)}</div>`;
  if (id === 'cut') return `<div class="field"><span>Direction</span>${seg('axis', 'Cut direction', [['', 'Off'], ['x', 'Side'], ['z', 'Front'], ['y', 'Top']], s.axis ?? '')}</div><div class="field"><span>Position</span>${slider('cutPos', s.pos, 'Cut position', !s.axis)}</div>`;
  return `<div class="field"><span>Spread</span>${slider('spread', s.spread, 'Spread the parts apart')}</div>${s.axis ? '<p class="hint">Moving this turns the cut off.</p>' : ''}`;
}
function syncDock(redraw = true) {
  const s = st();
  for (const b of document.querySelectorAll('[data-tray]')) {
    b.setAttribute('aria-expanded', String(b.dataset.tray === open));
    b.classList.toggle('on', { layers: s.cortex !== 'solid' || s.hemi !== 'both', cut: !!s.axis, spread: s.spread > 0 }[b.dataset.tray] ?? false);
  }
  $('colorBtn').setAttribute('aria-pressed', String(s.colors === 'group'));
  $('tray').hidden = !open;
  if (open && redraw) $('tray').innerHTML = trayHtml(open);
}
function setFull(on) { document.body.classList.toggle('full', on); $('fullBtn').setAttribute('aria-pressed', String(on)); $('fullBtn').querySelector('span').textContent = on ? 'Show panels' : 'Full view'; setTimeout(inset, calm.matches ? 0 : 280); }
$('dock').addEventListener('click', async (e) => {
  const b = e.target.closest('button'); if (!b || !viewer) return;
  const d = b.dataset;
  if (d.tray) { open = open === d.tray ? null : d.tray; syncDock(); return; }
  if (b.id === 'fullBtn') { setFull(!document.body.classList.contains('full')); return; }
  if (b.id === 'colorBtn') await viewer.set({ colors: st().colors === 'group' ? 'natural' : 'group' });
  else if (b.id === 'resetBtn') { endTour(); open = null; selected = null; viewer.reset(); deselect(); viewer.view('start'); }
  else if (d.view) { viewer.view(d.view); return; }
  else if (d.cortex) await viewer.set({ cortex: d.cortex });
  else if (d.hemi) await viewer.set({ hemi: d.hemi });
  else if (d.axis !== undefined) { try { await viewer.set({ axis: d.axis || null }); } catch { showNotice('The cut view data did not load. Check the connection and try again.'); } }
  const again = Object.keys(d)[0]; syncDock();
  if (again) $('tray').querySelector(`[data-${again}="${d[again]}"]`)?.focus();
});
$('dock').addEventListener('input', (e) => {
  const v = Number(e.target.value); e.target.style.setProperty('--v', `${v * 100}%`);
  if (e.target.id === 'cutPos') viewer.set({ pos: v });
  if (e.target.id === 'spread') { viewer.set({ spread: v, axis: null }); $('tray').querySelector('.hint')?.remove(); syncDock(false); }
});
addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (open) { const b = document.querySelector(`[data-tray="${open}"]`); open = null; syncDock(); b.focus(); }
  else if (document.body.classList.contains('full')) setFull(false);
  else if (selected) { endTour(); deselect(); }
});

// ---------- overlays on the model ----------
function showNotice(text, undo = false) { $('noticeText').textContent = text; $('notice').hidden = !text; $('unreveal').hidden = !undo; }
function onReveal(r) {
  if (!selected || !r) { showNotice(''); return; }
  showNotice(r.lower ? 'Lower brain made see-through' : r.deep ? 'Everything else made see-through' : r.ghost ? 'Surface made see-through' : r.hemi ? `${r.hemi === 'L' ? 'Right' : 'Left'} half hidden` : '', true);
}
$('unreveal').addEventListener('click', () => viewer?.unreveal());
function onHover(p, x, y) {
  const t = $('tip'); if (!p) { t.hidden = true; return; }
  const r = regions.get(p.region); t.innerHTML = `<b>${esc(r.name)}</b><span>${esc(r.plain)}${SIDE[p.side] ? `, ${SIDE[p.side]}` : ''}</span>`; t.style.setProperty('--c', groups.get(r.group).color); t.hidden = false;
  const w = t.offsetWidth, h = t.offsetHeight; t.style.left = `${Math.min(x + 16, innerWidth - w - 8)}px`; t.style.top = `${Math.max(8, Math.min(y + 18, innerHeight - h - 8))}px`;
}

const labelEl = $('label'), leaderEl = $('leader'), pathEl = $('leadPath'), edgeEl = $('leadEdge'), dotEl = $('leadDot');
const setPath = (d) => { pathEl.setAttribute('d', d); edgeEl.setAttribute('d', d); };
let stageW = innerWidth, stageH = innerHeight, labelWidth = 0, labelHeight = 0, room = { l: 0, r: 0, t: 0, b: 0 };
function drawLabel() {
  const a = selected ? viewer.anchor() : null, off = !a; if (leaderEl.hasAttribute('hidden') !== off) { leaderEl.toggleAttribute('hidden', off); labelEl.hidden = off; } if (off) return;
  const L = labelEl; if (!labelWidth) { labelWidth = L.offsetWidth; labelHeight = L.offsetHeight; }
  const W = stageW, H = stageH, free = { l: room.l + 14, r: W - room.r - 14, t: room.t + 12, b: H - room.b - 12 };
  // Where space is tight, the label sits along the bottom and the line drops to it.
  if (free.r - free.l < 560) {
    const lx = Math.max(free.l, Math.min(free.r - labelWidth, a.x - labelWidth / 2)), ly = free.b - labelHeight;
    setPath(`M${a.x.toFixed(1)} ${a.y.toFixed(1)}L${Math.max(lx + 16, Math.min(lx + labelWidth - 16, a.x)).toFixed(1)} ${ly.toFixed(1)}`);
    dotEl.setAttribute('cx', a.x.toFixed(1)); dotEl.setAttribute('cy', a.y.toFixed(1));
    L.classList.remove('end'); L.style.transform = `translate(${lx.toFixed(1)}px, ${ly.toFixed(1)}px)`;
    leaderEl.classList.toggle('off', a.hidden); L.classList.toggle('off', a.hidden); return;
  }
  // Point away from the middle of the brain, far enough to clear it where there is room.
  let dx = a.x - a.cx, dy = a.y - a.cy; const n = Math.hypot(dx, dy) || 1; dx /= n; dy /= n; if (n < 30) { dx = 0.7; dy = -0.7; }
  const right = dx >= 0, size = Math.min(free.r - free.l, free.b - free.t) / 2, reach = Math.max(70, Math.min(190, size * 0.98 - n)); dy = dy * 0.8 - 0.2;
  const ex = Math.max(free.l + (right ? 0 : labelWidth + 34), Math.min(free.r - (right ? labelWidth + 34 : 0), a.x + dx * reach + (right ? 18 : -18)));
  const ey = Math.max(free.t + labelHeight / 2, Math.min(free.b - labelHeight / 2, a.y + dy * reach - 22)), tail = right ? 24 : -24;
  setPath(`M${a.x.toFixed(1)} ${a.y.toFixed(1)}L${ex.toFixed(1)} ${ey.toFixed(1)}h${tail}`);
  dotEl.setAttribute('cx', a.x.toFixed(1)); dotEl.setAttribute('cy', a.y.toFixed(1));
  L.classList.toggle('end', !right); L.style.transform = `translate(${(right ? ex + tail : ex + tail - labelWidth).toFixed(1)}px, ${(ey - labelHeight / 2).toFixed(1)}px)`;
  leaderEl.classList.toggle('off', a.hidden); L.classList.toggle('off', a.hidden);
}
// The compass is built once; only its attributes change as the view turns.
const NAMES_SHORT = { F: 'Front', B: 'Back', L: 'Left', R: 'Right', T: 'Top', U: '' };
$('compass').innerHTML = '<circle r="36"/>' + Object.entries({ F: 'front', B: 'back', L: 'left', R: 'right', T: 'top', U: 'under' }).map(([k, v]) => `<line data-l="${k}"/><g data-view="${v}"><circle r="12"/><circle class="far" r="2.5"/><text>${NAMES_SHORT[k]}</text></g>`).join('');
const compassParts = Object.fromEntries(['F', 'B', 'L', 'R', 'T', 'U'].map((k, n) => { const g = $('compass').querySelectorAll('g')[n]; return [k, { g, line: $('compass').querySelector(`[data-l="${k}"]`), far: g.querySelector('.far'), text: g.querySelector('text'), near: null }]; }));
let compassKey = '';
function drawCompass() {
  const axes = viewer.axes(), key = axes.map((a) => a.x.toFixed(2) + a.y.toFixed(2)).join(); if (key === compassKey) return; compassKey = key;
  for (const a of axes) {
    const c = compassParts[a.k], x = (a.x * 30).toFixed(1), y = (-a.y * 30).toFixed(1), o = 0.28 + 0.72 * (a.z + 1) / 2, near = a.z > -0.25 && a.k !== 'U';
    c.g.setAttribute('transform', `translate(${x} ${y})`); c.g.setAttribute('opacity', o.toFixed(2));
    c.line.setAttribute('x2', (a.x * 18.6).toFixed(1)); c.line.setAttribute('y2', (-a.y * 18.6).toFixed(1)); c.line.setAttribute('opacity', (o * 0.5).toFixed(2));
    if (near !== c.near) { c.near = near; c.text.style.display = near ? '' : 'none'; c.far.style.display = near ? 'none' : ''; }
  }
}
$('compass').addEventListener('click', (e) => { const g = e.target.closest('[data-view]'); if (g) viewer?.view(g.dataset.view); });
function onFrame() { if (!viewer) return; drawLabel(); drawCompass(); }

// ---------- sheet (tablet and phone) ----------
const HEIGHTS = { peek: 78, half: 44, full: 88 };
function setSheet(h) { $('sheet').dataset.height = h; document.documentElement.style.setProperty('--sheet', h === 'peek' ? `${HEIGHTS.peek}px` : `${HEIGHTS[h]}dvh`); setTimeout(inset, calm.matches ? 0 : 340); }
function setTab(t) { $('sheet').dataset.tab = t; $('tabParts').setAttribute('aria-selected', String(t === 'parts')); $('tabInfo').setAttribute('aria-selected', String(t === 'info')); if ($('sheet').dataset.height === 'peek') setSheet('half'); }
$('tabParts').addEventListener('click', () => setTab('parts')); $('tabInfo').addEventListener('click', () => setTab('info'));
{
  let y0 = null, h0 = 0, dragged = false; const g = $('grip');
  g.addEventListener('pointerdown', (e) => { y0 = e.clientY; h0 = $('sheet').offsetHeight; dragged = false; g.setPointerCapture(e.pointerId); $('sheet').style.transition = 'none'; });
  g.addEventListener('pointermove', (e) => { if (y0 === null) return; const d = y0 - e.clientY; if (Math.abs(d) > 4) dragged = true; if (dragged) document.documentElement.style.setProperty('--sheet', `${Math.max(78, Math.min(innerHeight * 0.9, h0 + d))}px`); });
  const end = () => { if (y0 === null) return; y0 = null; $('sheet').style.transition = ''; if (!dragged) return; const f = $('sheet').offsetHeight / innerHeight; setSheet(f < 0.26 ? 'peek' : f < 0.66 ? 'half' : 'full'); };
  g.addEventListener('pointerup', end); g.addEventListener('pointercancel', end);
  g.addEventListener('click', () => { if (!dragged) setSheet({ peek: 'half', half: 'full', full: 'peek' }[$('sheet').dataset.height]); });
}
function inset() {
  if (!viewer) return;
  const full = document.body.classList.contains('full');
  if (sideways.matches) room = { l: 0, r: $('sheet').offsetWidth, t: 8, b: 76 };
  else if (sheetMode.matches) room = { l: 0, r: 0, t: 16, b: Math.min(innerHeight * 0.5, $('sheet').offsetHeight) + 84 };
  else room = { l: full ? 0 : $('index').offsetWidth + 16, r: full ? 0 : $('panel').offsetWidth + 16, t: 16, b: 92 };
  stageW = innerWidth; stageH = innerHeight; viewer.setInset(room); labelWidth = 0;
}
addEventListener('resize', () => { if (sheetMode.matches) document.body.classList.remove('full'); inset(); });

// ---------- start ----------
updateList(); renderPanel();
async function start() {
  $('loading').hidden = false; $('retry').hidden = true; $('loadText').textContent = 'Loading the brain'; $('loadBar').hidden = false;
  try {
    const { createViewer } = await import('./viewer.js');
    viewer = await createViewer($('scene'), { content, onHover, onReveal, onFrame, onProgress: (v) => { $('loadBar').value = v; }, onPick: (p) => { endTour(); if (p) { select(p.region, p.side); if (oneAtATime()) setTab('info'); } else if (selected) deselect(); } });
    $('loading').hidden = true; inset(); updateList(); renderPanel(); syncDock();
    if (!fromHash()) viewer.intro();
    if (new URLSearchParams(location.search).has('debug')) window.viewer = viewer;
  } catch (err) {
    console.error(err);
    const gl = (() => { try { return !!document.createElement('canvas').getContext('webgl2'); } catch { return false; } })();
    $('loadText').textContent = gl ? 'The 3D model did not load. You can still read about every part in the list.' : 'This browser cannot show 3D graphics. You can still read about every part in the list.';
    $('loadBar').hidden = true; $('retry').hidden = !gl; $('compass').toggleAttribute('hidden', true);
  }
}
$('retry').addEventListener('click', start);
start();
