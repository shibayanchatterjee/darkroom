# Darkroom — Vue 3 + TypeScript

Prompt- and pin-based photo retouching, plus a standard manual toolset:

- **Adjust panel** — brightness / contrast / color sliders, live, always editable, no prompt needed.
- **B&W** — one-click grayscale toggle.
- **Crop** — drag a rectangle, apply. Destructive: bakes the crop into new pixels.
- **Straighten** — angle slider (±45°) with a live rotation preview and a rule-of-thirds guide showing exactly what will remain; on apply, rotates and auto-crops away the empty corners (no black triangles) using the standard "largest interior rectangle" formula (`src/geometry.ts`).
- **Save a copy** — always exports a new file (`<original-name>-edited.png`) via a browser download; the uploaded photo is decoded once into an in-memory bitmap and is never written back to anywhere, so there's nothing on disk for the app to overwrite. **Revert to original** goes further and resets the whole working image back to that untouched upload — including undoing any crop or straighten — in case you want to start over after a destructive flatten.

Crop and straighten are **flatten operations**: they commit the current fully-composited image (including any sliders, prompt edits, heals, and AI fills applied so far) into a new base image, then reset markers/sliders and start a fresh entry in the log — same as "Flatten Image" in a conventional editor. Everything before that point can no longer be individually undone; the log entry documents what happened.

Three engines behind the prompt box:

| Engine | Handles | Where it runs | Speed |
|---|---|---|---|
| **filter** | brighten, contrast, saturate, warm/cool, blur, vignette, sepia, spotlight | client, CSS canvas filters | instant |
| **opencv** | remove, heal, smooth, blemish, clean up | client, OpenCV.js (WASM), `cv.inpaint` (Telea) | ~instant, first use downloads ~8MB |
| **generative** | replace with, turn into, add a, put a, generate | backend proxy → Stability AI inpainting | ~5–15s, costs money per call |

The parser (`src/promptParser.ts`) decides which engine a prompt needs. Tone/color words stay local and free. "Remove the blemish" reconstructs pixels locally with real inpainting. "Replace this with a sun hat" needs a diffusion model, so it's routed to your own backend.

## Run it

Two processes: the frontend, and the generative-fill proxy (only needed if you use "replace/add/generate" prompts).

**Frontend**
```bash
npm install
npm run dev
```

**Backend (optional, for AI fill)**
```bash
cd server
npm install
cp .env.example .env   # add your STABILITY_API_KEY
npm run dev
```

Then in the app, open **Settings** and confirm the backend URL matches (defaults to `http://localhost:8787`).

## Why a backend at all?

Diffusion APIs require a secret key. A key embedded in browser code is a key anyone can steal from devtools — so the client never talks to the provider directly. `server/index.ts` is a thin proxy: it takes `{image, mask, prompt}`, forwards to Stability AI with the key attached server-side, and returns the generated image. Swap `STABILITY_URL` in `server/index.ts` for another provider (Replicate, FLUX Fill, Adobe Firefly) if you prefer — the request/response shape is the only provider-specific part.

## Structure

- `src/promptParser.ts` — engine routing + filter deltas, pure/typed/testable
- `src/inpaint.ts` + `src/opencvLoader.ts` — local OpenCV.js inpainting, lazy-loaded
- `src/generativeFill.ts` — builds the mask, calls the backend proxy
- `src/types.ts` — `Edit` now carries an `engine` (`filter` / `opencv` / `generative` / `commit`) and async `status` (`pending`/`done`/`error`)
- `src/geometry.ts` — `largestInteriorRect` + `rotateAndCrop`, pure functions, unit-testable without a DOM
- `src/App.vue` — render pipeline: filter edits and the Adjust-panel sliders stay live/recomputed every frame; opencv/generative edits are computed once and cached as an image; crop/straighten flatten the current composite into a new base image
- `server/` — Express proxy, holds the API key

## Known limitation: the mask is just a circle

Neither engine currently knows the true shape of the thing under your pin — the mask sent to OpenCV or the diffusion API is the marker's circular radius, not a traced object outline. That's fine for small round things (blemishes, dust spots) and adequate for generative fill on approximately-marker-sized subjects, but a large or oddly-shaped object will get a visible circular seam.

The natural upgrade: run **Segment Anything (SAM)** on the click point to get a precise object mask instead of a fixed circle, then feed that mask into both `inpaintCircle` and `requestGenerativeFill`. SAM has a browser-friendly ONNX export (`onnxruntime-web`) that could slot in next to the OpenCV.js loader here.
