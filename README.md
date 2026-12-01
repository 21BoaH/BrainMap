# Brain Explorer

A realistic 3D human brain you can turn, open, cut and click. **Live: https://21boah.github.io/BrainMap/**

## Run it

```powershell
npm start
```

Then open http://127.0.0.1:4320. The `public` folder is plain static files and can be hosted anywhere. Every push to `main` publishes it through `.github/workflows/pages.yml`.

## Folders

| Path | What it is |
|---|---|
| `public/` | The finished site: `index.html`, `styles.css`, `js/main.js` (interface), `js/viewer.js` (3D), `js/materials.js`, `js/slice.js` |
| `research/regions.json` | Text for every part, with sources and review state. Edit this, then run `npm run assets` |
| `research/tours.json` | Guided tours |
| `scripts/build-model.mjs` | Turns the Brainder files into `public/models/*.glb` (about 3 minutes) |
| `scripts/build-volume.mjs` | Builds the data for the gray ribbon in cut views |
| `scripts/fit-hra.mjs`, `scripts/build-atlas-parts.mjs` | Fit and pack the four atlas parts into `public/models/atlas-parts.glb` |
| `source/` | The original downloads, and the fitted parts |

To rebuild the model, extract the three archives into `source/extracted`, run `npm install`, then `npm run model`. For the atlas parts, run `node scripts/fit-hra.mjs source/extracted source/3d-allen-f-brain.glb`, then `node scripts/build-atlas-parts.mjs`.

## Speed

- All shading is one hand-written shader (`js/materials.js`). Every variant is compiled during loading, so no control stutters on first use.
- The cut face is drawn into a texture only when the cut moves (`js/slice.js`).
- Nearest parts are drawn first, and parts sealed inside a whole brain or on the removed side of a cut are skipped.
- The canvas never changes size while things move. If a machine cannot keep up, a smaller picture is stretched over the stage until motion stops.
- Add `?debug` to the address to get `window.viewer` for measuring.

## What is measured and what is not

- Measured: the shape of the cortex and deep structures, from one person's MRI, and the 34 region borders per side.
- Drawn for realism: colors, small vessels, fine grain, and the thin folds of the cerebellum.
- Estimated: borders between midbrain, pons and medulla; gray ribbon thickness in cut views.
- Approximate: hypothalamus, pineal gland, optic chiasm and substantia nigra. They come from an averaged atlas brain fitted to this one. In leave-one-out tests, similar structures landed 3.8 to 6.0 mm from their true center (`source/fitted/fit-report.json`). The pineal gland was also moved 2.25 mm so it rests on the midbrain.
- No 3D shape yet: pituitary.

## Credit and license

The model is derived from "Brain for Blender" by Anderson M. Winkler, https://brainder.org/research/brain-for-blender/, CC BY-SA 3.0. The modified files `public/models/brain-*.glb` and `cortex-distance.bin.gz` are also CC BY-SA 3.0: https://creativecommons.org/licenses/by-sa/3.0/

Changes to the Brainder model: region labels moved onto the full surface, borders cut, meshes simplified, deep structures smoothed, brainstem split by estimated planes, shading data added.

`public/models/atlas-parts.glb` is adapted from "3D Reference Organ for Brain, Female", v1.4, Human Reference Atlas, by Kristen Browne and Heidi Schlehlein, https://cdn.humanatlas.io/digital-objects/ref-organ/brain-female/v1.4/, CC BY 4.0, which builds on the Allen Human Reference Atlas, 3D, 2020 (Ding et al., RRID:SCR_017764). Changes: fitted to another brain, smoothed, remeshed. The Allen Institute's general terms say noncommercial use only, which conflicts with that license, so ask them before commercial use. To remove these parts, delete the file; the viewer works without it.

three.js and three-mesh-bvh are MIT licensed (see `public/vendor`).

Educational only. Not medical advice. The text has not been reviewed by an expert.
