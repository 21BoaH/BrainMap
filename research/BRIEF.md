# Interactive 3D brain: research brief

Compiled 2026-12-01 as research before the build. The viewer has since been built: see `../README.md`. Where the two differ, the README is current. Content for every clickable part is in `regions.json`.

## 1. Recommendation

1. **Base model:** Brainder "Brain for Blender". It is one real person's brain from 0.8 mm MRI, already split into one mesh per region. Licence CC BY-SA 3.0.
2. **Small deep parts it probably lacks** (hypothalamus, pituitary, pineal, midbrain, pons, medulla, optic chiasm, substantia nigra): BodyParts3D or the Human Reference Atlas, both CC BY 4.0, aligned to the base model.
3. **Rendering:** three.js `WebGLRenderer`, pinned to 0.186.x to match the installed skills (0.187.0 is the newest release).
4. **Clicking:** one named mesh per region, plus `three-mesh-bvh` for fast picking.
5. **Content:** `regions.json`, after a neuroanatomy review.

## 2. Model sources compared

| Source | What it is | Clickable parts | Licence | Size | Verdict |
|---|---|---|---|---|---|
| [Brainder](https://brainder.org/research/brain-for-blender/) | One real brain, FreeSurfer 5.2 surfaces | One file per region: DK, DKT or Destrieux atlas, plus subcortical | CC BY-SA 3.0 | DK pial OBJ 8.2 MB, subcortical OBJ 3.4 MB, full pial 6.9 MB (compressed) | **Use as base** |
| [Human Reference Atlas brain v1.4](https://cdn.humanatlas.io/digital-objects/ref-organ/brain-female/v1.4/) | Allen atlas drawn on an average of 152 brains; [141 structures mirrored to make both sides](https://3d.nih.gov/entries/20960) | Named GLB nodes, 108 listed in the female metadata, with UBERON IDs | CC BY 4.0 per HRA and NIH 3D | GLB 12.0 MB | Deep parts. An average, mirrored brain looks less natural |
| [BodyParts3D](https://dbarchive.biosciencedbc.jp/en/bodyparts3d/lic.html) | Whole-body model | Lists gyri, thalamus, hippocampus, midbrain, pons, medulla, pituitary, optic chiasm, arteries | CC BY 4.0 (page updated 2025-02-27) | 62 MB or 136 MB zip | Deep parts and blood vessels |
| [SPL/NAC atlas](https://www.openanatomy.org/atlas-pages/atlas-spl-nac-brain.html) | One 42-year-old man, MRI | 160+ models (repository) or 300+ structures (site); the two disagree | 3D Slicer licence, part B | Not checked | Backup |
| [Z-Anatomy](https://github.com/Z-Anatomy/Models-of-human-anatomy) | Whole-body Blender atlas | Many | CC BY-SA 4.0, but some parts are non-commercial | Not checked | Avoid, mixed terms |
| NIH 3D "Johnson J" brains (21159 to 21161) | Single files | Not stated | Marked CC BY | Not checked | Avoid: credits name scrap-car and recycling businesses, so the origin is doubtful |

### Licence notes (not legal advice)

- **Brainder is share-alike.** A modified version of the meshes must carry the same kind of licence, with credit to Anderson Winkler and a link. The terms attach to the model files. Whether they reach further into your app is a question for a lawyer if you plan to sell it.
- **Allen conflict.** The Allen Institute's general terms say noncommercial only. The dataset's own [forum post](https://community.brain-map.org/t/allen-human-reference-atlas-3d-2020-new/405) says CC BY 4.0 from 1 September 2022, and HRA and NIH 3D publish the GLB as CC BY 4.0. Ask Allen before commercial use.
- **BodyParts3D.** Old copies on GitHub say CC BY-SA 2.1 Japan. The owner's page now says CC BY 4.0, so download from the owner.
- **OpenStax is not used.** Its page states CC BY-NC-SA and restricts use in AI tools. One fetch read it before that notice was seen. No text from it was used.

### Still unknown until files are opened

- Brainder file naming, whether both hemispheres are present in every archive (the previews show only the left), and which subcortical structures are included. The `aseg` labels in `regions.json` are what FreeSurfer normally produces, not confirmed.
- Triangle counts of every model.
- Thalamus, amygdala, caudate and globus pallidus do not appear in the HRA female metadata list. They may still be in the GLB.

## 3. Preparing the model

Order matters here. These are the usual causes of an ugly result.

1. **Seams.** Region meshes cut from one surface have open edges. Normals computed per region create visible lines. Compute normals on the full hemisphere, then copy them to region vertices by position.
2. **Cracks from simplifying.** Lock borders (`simplify --lock-border true`), or simplify the whole hemisphere and split afterwards.
3. **Cracks from compression.** By default each mesh may get its own rounding grid, so shared edges stop matching. Use one grid for all: gltf-transform has `--quantization-volume` for this (flag confirmed in its source; confirm the accepted values with `--help`).
4. **Axes.** FreeSurfer uses x right, y front, z up, in millimetres. three.js is y-up. Rotate -90 degrees about x and scale once, at the root.
5. **Baked data.** Store fold depth and ambient occlusion per vertex. FreeSurfer surfaces have no UVs, so vertex data and triplanar detail are simpler than textures.
6. **Cerebellum.** The scan software's cerebellum is a smooth lump without fine leaves. Add procedural folds or replace the mesh. This is the biggest realism gap.
7. **Brainstem.** FreeSurfer usually gives one mesh. Split it, or use midbrain, pons and medulla from another source.
8. **Naming.** Name nodes `lh.precentral`, `rh.precentral` and so on, so they map to `mesh.labels`.

Starting budget, to be tuned by measurement: about 300,000 triangles on desktop and 120,000 on phones, 5 MB or less for the model, pixel ratio capped at 2.

## 4. Making it look real

- **Material:** `MeshPhysicalMaterial`, roughness about 0.5, light clearcoat for the wet surface. Avoid `transmission`, which is costly and wrong for tissue.
- **Color:** pinkish beige ridges and darker, redder grooves driven by baked depth. Offer this "natural" view first and group colors as a second view.
- **Soft light:** a small warm rim and wrap term in the shader imitates light scattering in tissue.
- **Lighting:** soft image-based light, one key light, one rim light.
- **Contact shading:** baked occlusion does most of the work. Add an ambient occlusion pass on desktop only.
- **Blood vessels:** optional, from BodyParts3D arteries. They add a lot of realism but need fitting to the surface.
- **Output:** `EffectComposer` order is render, linear effects, `SMAAPass`, `OutputPass`.

## 5. Interaction

**Core**
- Hover highlights and names a part. Click selects it, moves the camera and opens the panel. Escape clears.
- A drag must not count as a click: ignore it if the pointer moved more than about 5 px.
- Raycasting still hits invisible meshes, so keep an explicit list of pickable meshes and update it when layers change.
- Views: whole, left, right, inside, deep structures, exploded, see-through cortex, slice.
- Search box and grouped list that select the same parts.
- Shareable links such as `#region=hippocampus`.

**Reaching hidden parts.** The insula, Heschl's gyrus, the inner surface and everything deep cannot be clicked from outside. Selecting them from the list must fade or open what covers them. Without this, 23 of the 57 entries (every non-cortical one) are mostly unreachable, plus several cortical ones.

**Panel, per part:** name and plain name, location, what it does, how it works, connections, what damage does, everyday example, confidence label, sources.

**Other sections:** how the brain works, myths, guided tours (a word you hear, catching a ball, making a memory).

**Accessibility:** the canvas cannot be used by a screen reader, so the list and panel must work without it. Full keyboard use, visible focus, color never the only signal, reduced-motion support.

**Phones:** bottom sheet panel, large touch targets, lower-detail model.

## 6. Technology

| Need | Choice | Latest, checked 2026-12-01 |
|---|---|---|
| 3D | three, pinned to 0.186.x | 0.187.0, MIT |
| Picking | three-mesh-bvh | 0.10.0, MIT, needs three 0.159+ |
| Camera moves | camera-controls, or OrbitControls | 3.1.2, MIT |
| Model processing | @gltf-transform/cli | 4.5.1, MIT |
| Compression | meshopt | 1.3.0, MIT |

Roughly 68 cortical and 30 other meshes means about 100 draw calls, which is fine without merging.

## 7. Content status

`regions.json` has 57 clickable entries in 13 groups, 5 facts, 7 "how it works" notes and 5 myths.

| Review state | Entries | Meaning |
|---|---|---|
| cross-checked | 34 | Identity and main role agreed with an independent summary |
| partly-checked | 13 | Location or general role agreed; specific functions not confirmed |
| needs-source | 10 | General knowledge only |

Automated checks passed: valid structure, all 34 Desikan-Killiany regions present, 53 UBERON IDs resolve to the matching term, 18 DOIs resolve.

**Limits**
- The "damage" and "connects" lines were not checked one by one.
- Most papers were read as abstracts only. The energy figure (2% and 20%) comes from a search excerpt. The 1957 memory paper was confirmed to exist but not read.
- NCBI Bookshelf, PubMed Central and NINDS blocked automated reading, so clinical reference pages were not used.
- "The cerebellum holds most of the brain's neurons" fits the cortex holding 19%, but the exact count was not confirmed.
- The 10% myth has no source attached yet.
- Have a neuroanatomist review it before the public sees it. Keep the "not medical advice" line.

## 8. Build order

1. Download and inspect Brainder files; confirm names and counts.
2. Processing script: OBJ to one optimized GLB, seam-safe.
3. Viewer: load, orbit, hover, click, panel. Check on a phone.
4. Realism: baked depth and occlusion, material, light.
5. Hidden parts: fade, inside view, explode, slice.
6. Add the missing deep parts and a better cerebellum.
7. Tours, search, links, accessibility pass.
8. Expert content review.

## 9. Decisions for the owner

- **Personal, free public or commercial?** This decides whether share-alike is acceptable.
- **Audience.** The text is written for curious adults and older students.
- **Depth.** 57 parts is a good first version. The Destrieux split offers finer cortical regions.
