<script setup lang="ts">
import { ref, reactive, computed, watch, nextTick, markRaw } from "vue";
import type { Marker, Edit, GlobalDelta } from "./types";
import { parsePrompt } from "./promptParser";
import { inpaintCircle } from "./inpaint";
import { requestGenerativeFill } from "./generativeFill";
import { largestInteriorRect, rotateAndCrop } from "./geometry";
import ToolButton from "./components/ToolButton.vue";

let uidCounter = 1;
const nextId = (): number => uidCounter++;

const imgEl = ref<HTMLImageElement | null>(null);
// Pristine, never-mutated reference to the uploaded photo. imgEl gets
// reassigned to new baked images on crop/straighten, but this pointer
// always stays valid so the user can get back to the untouched original.
const originalImgEl = ref<HTMLImageElement | null>(null);
const originalDims = reactive({ w: 0, h: 0 });
const originalFileName = ref("darkroom");
const dims = reactive({ w: 0, h: 0 });
const markers = ref<Marker[]>([]);
const edits = ref<Edit[]>([]);
const selectedMarker = ref<number | null>(null);
const markerMode = ref(false);
const promptText = ref("");
const flash = ref("");
const backendUrl = ref("http://localhost:8787");
const showSettings = ref(false);

// --- direct/manual adjustments (Lightroom-style Basic panel: always live,
// not part of the prompt log, reset to neutral whenever the image is
// flattened by crop/straighten) ---
const brightnessAdj = ref(0); // -100..100
const contrastAdj = ref(0);   // -100..100
const colorAdj = ref(0);      // -100..100 (saturation)
const bwToggle = ref(false);

// --- crop tool ---
const cropMode = ref(false);
const cropRect = reactive({ x: 5, y: 5, w: 90, h: 90 }); // percentages
type DragKind = "move" | "nw" | "ne" | "sw" | "se" | null;
const dragKind = ref<DragKind>(null);
const dragStart = reactive({ mx: 0, my: 0, rect: { x: 0, y: 0, w: 0, h: 0 } });

// --- straighten tool ---
const straightenMode = ref(false);
const straightenAngle = ref(0); // degrees, -45..45

const canvasRef = ref<HTMLCanvasElement | null>(null);
const wrapRef = ref<HTMLDivElement | null>(null);
const fileRef = ref<HTMLInputElement | null>(null);

const resultImageCache = new Map<number, HTMLImageElement>();

let flashTimer: number | undefined;
function flashMsg(msg: string): void {
  flash.value = msg;
  window.clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => (flash.value = ""), 2400);
}

/* ---------------- image load ---------------- */
function handleFile(file: File | null | undefined): void {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (e: ProgressEvent<FileReader>) => {
    const img = new Image();
    img.onload = () => {
      const raw = markRaw(img);
      imgEl.value = raw;
      originalImgEl.value = raw; // same immutable bitmap; imgEl is later
                                  // reassigned to new objects, never this one
      dims.w = img.naturalWidth;
      dims.h = img.naturalHeight;
      originalDims.w = dims.w;
      originalDims.h = dims.h;
      originalFileName.value = file.name.replace(/\.[a-zA-Z0-9]+$/, "") || "darkroom";
      resetEverything();
      nextTick(render);
    };
    img.src = e.target?.result as string;
  };
  reader.readAsDataURL(file);
}

function onFileInputChange(e: Event): void {
  const target = e.target as HTMLInputElement;
  handleFile(target.files?.[0]);
}

function revertToOriginal(): void {
  if (!originalImgEl.value) return;
  imgEl.value = originalImgEl.value;
  dims.w = originalDims.w;
  dims.h = originalDims.h;
  resetEverything();
  flashMsg("reverted to original photo");
  nextTick(render);
}

function resetEverything(): void {
  markers.value = [];
  edits.value = [];
  resultImageCache.clear();
  selectedMarker.value = null;
  brightnessAdj.value = 0;
  contrastAdj.value = 0;
  colorAdj.value = 0;
  bwToggle.value = false;
  cropMode.value = false;
  straightenMode.value = false;
  straightenAngle.value = 0;
}

/* ---------------- render pipeline ---------------- */
function buildGlobalFilterString(editList: Edit[]): { filter: string; vignette: number } {
  let b = 1, c = 1, s = 1, hue = 0, sep = 0, gray = bwToggle.value ? 1 : 0, blur = 0, vig = 0;
  editList
    .filter((e) => e.scope === "global" && e.engine === "filter")
    .forEach((e) => {
      const d = e.delta as GlobalDelta;
      if (d.brightness) b *= d.brightness;
      if (d.contrast) c *= d.contrast;
      if (d.saturate) s *= d.saturate;
      if (d.hue) hue += d.hue;
      if (d.sepia) sep = Math.min(1, sep + d.sepia);
      if (d.grayscale) gray = 1;
      if (d.blur) blur += d.blur;
      if (d.vignette) vig = Math.min(1, vig + d.vignette);
    });

  // manual sliders layer on top of prompt-driven edits
  b *= 1 + (brightnessAdj.value / 100) * 0.9;
  c *= 1 + (contrastAdj.value / 100) * 0.8;
  s *= 1 + (colorAdj.value / 100) * 1.0;
  b = Math.max(0, b);
  c = Math.max(0, c);
  s = Math.max(0, s);

  const filter = `brightness(${b.toFixed(3)}) contrast(${c.toFixed(3)}) saturate(${(gray ? 0 : s).toFixed(3)}) hue-rotate(${hue.toFixed(1)}deg) sepia(${sep.toFixed(3)}) blur(${blur.toFixed(2)}px) grayscale(${gray})`;
  return { filter, vignette: vig };
}

function markerIndex(id: number | null | undefined): number {
  if (id === null || id === undefined) return 0;
  return markers.value.findIndex((m) => m.id === id) + 1;
}

function featherMask(W: number, H: number, cx: number, cy: number, radius: number): HTMLCanvasElement {
  const mask = document.createElement("canvas");
  mask.width = W; mask.height = H;
  const mctx = mask.getContext("2d")!;
  const grad = mctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.65, "rgba(255,255,255,1)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  mctx.fillStyle = grad;
  mctx.fillRect(0, 0, W, H);
  return mask;
}

function render(): void {
  const canvas = canvasRef.value;
  const img = imgEl.value;
  if (!canvas || !img || !dims.w || !dims.h) return;

  const W = dims.w, H = dims.h;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, W, H);

  const { filter: globalFilter, vignette } = buildGlobalFilterString(edits.value);

  ctx.filter = globalFilter;
  ctx.drawImage(img, 0, 0, W, H);
  ctx.filter = "none";

  if (vignette > 0) {
    const grad = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.72);
    grad.addColorStop(0, "rgba(0,0,0,0)");
    grad.addColorStop(1, `rgba(0,0,0,${Math.min(0.85, vignette)})`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);
  }

  edits.value
    .filter((e) => e.scope === "local")
    .forEach((e) => {
      const marker = markers.value.find((mk) => mk.id === e.markerId);
      if (!marker) return;
      const cx = (marker.xPct / 100) * W;
      const cy = (marker.yPct / 100) * H;

      if (e.engine === "filter") {
        const d = e.delta as { brightness?: number; saturate?: number; blur?: number; radius?: number };
        const radius = ((d.radius || 18) / 100) * Math.max(W, H);
        const extra: string[] = [];
        if (d.brightness) extra.push(`brightness(${d.brightness})`);
        if (d.saturate) extra.push(`saturate(${d.saturate})`);
        if (d.blur) extra.push(`blur(${d.blur}px)`);

        const temp = document.createElement("canvas");
        temp.width = W; temp.height = H;
        const tctx = temp.getContext("2d")!;
        tctx.filter = `${globalFilter} ${extra.join(" ")}`;
        tctx.drawImage(img, 0, 0, W, H);
        tctx.filter = "none";
        tctx.globalCompositeOperation = "destination-in";
        tctx.drawImage(featherMask(W, H, cx, cy, radius), 0, 0);
        ctx.drawImage(temp, 0, 0);
        return;
      }

      if (e.engine !== "opencv" && e.engine !== "generative") return;
      if (e.status !== "done") return;
      const resultImg = resultImageCache.get(e.id);
      if (!resultImg) return;
      const radius = ((e.radius || 18) / 100) * Math.max(W, H);

      const temp = document.createElement("canvas");
      temp.width = W; temp.height = H;
      const tctx = temp.getContext("2d")!;
      tctx.drawImage(resultImg, 0, 0, W, H);
      tctx.globalCompositeOperation = "destination-in";
      tctx.drawImage(featherMask(W, H, cx, cy, radius), 0, 0);
      ctx.drawImage(temp, 0, 0);
    });
}

watch(
  [edits, markers, () => dims.w, () => dims.h, brightnessAdj, contrastAdj, colorAdj, bwToggle],
  render,
  { deep: true }
);

/* ---------------- flatten (crop/straighten commit) ---------------- */
function flattenTo(canvas: HTMLCanvasElement, desc: string): void {
  const outImg = new Image();
  outImg.onload = () => {
    imgEl.value = markRaw(outImg);
    dims.w = canvas.width;
    dims.h = canvas.height;
    markers.value = [];
    resultImageCache.clear();
    brightnessAdj.value = 0;
    contrastAdj.value = 0;
    colorAdj.value = 0;
    bwToggle.value = false;
    selectedMarker.value = null;
    const id = nextId();
    edits.value = [{
      id, scope: "global", engine: "commit", delta: {},
      desc, raw: `[${desc}]`, matched: true, status: "done",
    }];
    nextTick(render);
    flashMsg(desc);
  };
  outImg.src = canvas.toDataURL("image/png");
}

/* ---------------- crop tool ---------------- */
function startCrop(): void {
  if (!imgEl.value) return;
  straightenMode.value = false;
  cropRect.x = 5; cropRect.y = 5; cropRect.w = 90; cropRect.h = 90;
  cropMode.value = true;
}
function cancelCrop(): void {
  cropMode.value = false;
}
function applyCrop(): void {
  const canvas = canvasRef.value;
  if (!canvas) return;
  const sx = (cropRect.x / 100) * dims.w;
  const sy = (cropRect.y / 100) * dims.h;
  const sw = (cropRect.w / 100) * dims.w;
  const sh = (cropRect.h / 100) * dims.h;
  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.round(sw));
  out.height = Math.max(1, Math.round(sh));
  const octx = out.getContext("2d");
  if (!octx) return;
  octx.drawImage(canvas, sx, sy, sw, sh, 0, 0, out.width, out.height);
  cropMode.value = false;
  flattenTo(out, `Cropped to ${out.width}×${out.height}`);
}

function clampCropRect(): void {
  cropRect.w = Math.min(cropRect.w, 100 - cropRect.x);
  cropRect.h = Math.min(cropRect.h, 100 - cropRect.y);
  cropRect.x = Math.max(0, Math.min(cropRect.x, 100 - 4));
  cropRect.y = Math.max(0, Math.min(cropRect.y, 100 - 4));
  cropRect.w = Math.max(4, cropRect.w);
  cropRect.h = Math.max(4, cropRect.h);
}

function beginDrag(kind: Exclude<DragKind, null>, e: MouseEvent): void {
  e.preventDefault();
  e.stopPropagation();
  dragKind.value = kind;
  dragStart.mx = e.clientX;
  dragStart.my = e.clientY;
  dragStart.rect = { ...cropRect };
  window.addEventListener("mousemove", onDrag);
  window.addEventListener("mouseup", endDrag);
}

function onDrag(e: MouseEvent): void {
  const wrap = wrapRef.value;
  if (!wrap || !dragKind.value) return;
  const rect = wrap.getBoundingClientRect();
  const dxPct = ((e.clientX - dragStart.mx) / rect.width) * 100;
  const dyPct = ((e.clientY - dragStart.my) / rect.height) * 100;
  const start = dragStart.rect;

  if (dragKind.value === "move") {
    cropRect.x = start.x + dxPct;
    cropRect.y = start.y + dyPct;
  } else {
    if (dragKind.value.includes("w")) { cropRect.x = start.x + dxPct; cropRect.w = start.w - dxPct; }
    if (dragKind.value.includes("e")) { cropRect.w = start.w + dxPct; }
    if (dragKind.value.includes("n")) { cropRect.y = start.y + dyPct; cropRect.h = start.h - dyPct; }
    if (dragKind.value.includes("s")) { cropRect.h = start.h + dyPct; }
  }
  clampCropRect();
}

function endDrag(): void {
  dragKind.value = null;
  window.removeEventListener("mousemove", onDrag);
  window.removeEventListener("mouseup", endDrag);
}

/* ---------------- straighten tool ---------------- */
function startStraighten(): void {
  if (!imgEl.value) return;
  cropMode.value = false;
  straightenAngle.value = 0;
  straightenMode.value = true;
}
function cancelStraighten(): void {
  straightenMode.value = false;
  straightenAngle.value = 0;
}
function applyStraighten(): void {
  const canvas = canvasRef.value;
  if (!canvas || straightenAngle.value === 0) { straightenMode.value = false; return; }
  const out = rotateAndCrop(canvas, dims.w, dims.h, straightenAngle.value);
  straightenMode.value = false;
  flattenTo(out, `Straightened ${straightenAngle.value.toFixed(1)}°, cropped to ${out.width}×${out.height}`);
}

const straightenGuide = computed(() => {
  if (!straightenMode.value || !dims.w || !dims.h) return { wPct: 100, hPct: 100 };
  const angleRad = (straightenAngle.value * Math.PI) / 180;
  const { w, h } = largestInteriorRect(dims.w, dims.h, angleRad);
  return { wPct: (w / dims.w) * 100, hPct: (h / dims.h) * 100 };
});

/* ---------------- interactions ---------------- */
function handleCanvasClick(e: MouseEvent): void {
  if (cropMode.value || straightenMode.value) return;
  if (!markerMode.value || !imgEl.value) return;
  const canvas = canvasRef.value;
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  const xPct = ((e.clientX - rect.left) / rect.width) * 100;
  const yPct = ((e.clientY - rect.top) / rect.height) * 100;
  const id = nextId();
  markers.value.push({ id, xPct, yPct });
  selectedMarker.value = id;
  markerMode.value = false;
  flashMsg(`Pin #${markers.value.length} placed`);
}

function updateEdit(id: number, patch: Partial<Edit>): void {
  const idx = edits.value.findIndex((e) => e.id === id);
  if (idx === -1) return;
  edits.value[idx] = { ...edits.value[idx], ...patch };
}

async function applyPrompt(): Promise<void> {
  if (!promptText.value.trim() || !imgEl.value) return;
  const hasTarget = selectedMarker.value !== null;
  const raw = promptText.value;
  const parsed = parsePrompt(raw, hasTarget);
  const id = nextId();
  promptText.value = "";

  const markerId = selectedMarker.value ?? undefined;
  const marker = markerId ? markers.value.find((m) => m.id === markerId) : undefined;

  if (parsed.engine === "opencv" && marker) {
    edits.value.push({
      id, scope: "local", engine: "opencv", markerId: marker.id,
      delta: {}, radius: parsed.local.radius ?? 18,
      desc: parsed.desc, raw, matched: true, status: "pending",
    });
    try {
      const radiusPx = ((parsed.local.radius ?? 18) / 100) * Math.max(dims.w, dims.h);
      const cx = (marker.xPct / 100) * dims.w;
      const cy = (marker.yPct / 100) * dims.h;
      const outCanvas = await inpaintCircle(imgEl.value, dims.w, dims.h, cx, cy, radiusPx, flashMsg);
      const outImg = new Image();
      await new Promise<void>((resolve, reject) => {
        outImg.onload = () => resolve();
        outImg.onerror = () => reject(new Error("Failed to load inpaint result"));
        outImg.src = outCanvas.toDataURL();
      });
      resultImageCache.set(id, markRaw(outImg));
      updateEdit(id, { status: "done" });
      flashMsg("healed locally with OpenCV");
    } catch (err) {
      updateEdit(id, { status: "error", errorMessage: (err as Error).message });
    }
    return;
  }

  if (parsed.engine === "generative" && marker) {
    const radius = parsed.local.radius ?? 22;
    edits.value.push({
      id, scope: "local", engine: "generative", markerId: marker.id,
      delta: {}, radius, desc: parsed.desc, raw, matched: true, status: "pending",
    });
    try {
      const resultUrl = await requestGenerativeFill(imgEl.value, dims.w, dims.h, marker, radius, raw, backendUrl.value);
      const outImg = new Image();
      await new Promise<void>((resolve, reject) => {
        outImg.onload = () => resolve();
        outImg.onerror = () => reject(new Error("Failed to load generated result"));
        outImg.src = resultUrl;
      });
      resultImageCache.set(id, markRaw(outImg));
      updateEdit(id, { status: "done" });
      flashMsg("generative fill complete");
    } catch (err) {
      updateEdit(id, { status: "error", errorMessage: (err as Error).message });
    }
    return;
  }

  if (marker) {
    edits.value.push({
      id, scope: "local", engine: "filter", markerId: marker.id,
      delta: parsed.local, desc: parsed.desc, raw, matched: parsed.matched, status: "done",
    });
  } else {
    edits.value.push({
      id, scope: "global", engine: "filter",
      delta: parsed.global, desc: parsed.desc, raw, matched: parsed.matched, status: "done",
    });
  }
}

function onPromptKeydown(e: KeyboardEvent): void {
  if (e.key !== "Enter" || e.shiftKey) return;
  e.preventDefault();
  applyPrompt();
}

function removeEdit(id: number): void {
  resultImageCache.delete(id);
  edits.value = edits.value.filter((e) => e.id !== id);
}
function undo(): void {
  const last = edits.value[edits.value.length - 1];
  if (last) resultImageCache.delete(last.id);
  edits.value = edits.value.slice(0, -1);
}
function resetAll(): void {
  resetEverything();
}
function removeMarker(id: number): void {
  edits.value.filter((e) => e.markerId === id).forEach((e) => resultImageCache.delete(e.id));
  markers.value = markers.value.filter((m) => m.id !== id);
  edits.value = edits.value.filter((e) => e.markerId !== id);
  if (selectedMarker.value === id) selectedMarker.value = null;
}
function toggleMarkerSelect(id: number): void {
  selectedMarker.value = selectedMarker.value === id ? null : id;
}
function resetAdjustments(): void {
  brightnessAdj.value = 0;
  contrastAdj.value = 0;
  colorAdj.value = 0;
}

function saveCopy(): void {
  const canvas = canvasRef.value;
  if (!canvas) return;
  const link = document.createElement("a");
  const base = originalFileName.value || "darkroom";
  link.download = `${base}-edited.png`;
  link.href = canvas.toDataURL("image/png");
  link.click();
  flashMsg("saved a copy — original photo untouched");
}

const reversedEdits = computed(() => edits.value.slice().reverse());
const pendingMarkerIds = computed(
  () => new Set(edits.value.filter((e) => e.status === "pending").map((e) => e.markerId))
);

function engineLabel(e: Edit): string {
  if (e.engine === "opencv") return `HEAL · PIN ${markerIndex(e.markerId)}`;
  if (e.engine === "generative") return `AI FILL · PIN ${markerIndex(e.markerId)}`;
  if (e.engine === "commit") return "FLATTEN";
  return e.scope === "local" ? `PIN ${markerIndex(e.markerId)}` : "GLOBAL";
}
</script>

<template>
  <div class="app">
    <header class="header">
      <div class="brand">
        <span class="brand-title">Darkroom</span>
        <span class="brand-sub">PROMPT &amp; PIN RETOUCHING</span>
      </div>
      <span v-if="flash" class="flash">{{ flash }}</span>
    </header>

    <div class="layout">
      <!-- Canvas area -->
      <div class="canvas-col">
        <div v-if="!imgEl" class="dropzone" @click="fileRef?.click()">
          <div class="dropzone-title">Load a frame</div>
          <div class="dropzone-sub">click to choose a photo — .jpg / .png</div>
        </div>

        <div v-else>
          <div ref="wrapRef" class="canvas-wrap">
            <canvas
              ref="canvasRef"
              @click="handleCanvasClick"
              :class="{ crosshair: markerMode }"
              :style="straightenMode ? { transform: `rotate(${straightenAngle}deg)` } : {}"
            />

            <!-- pins (hidden during geometry tools) -->
            <template v-if="!cropMode && !straightenMode">
              <div
                v-for="m in markers"
                :key="m.id"
                class="pin"
                :class="{ pending: pendingMarkerIds.has(m.id) }"
                :style="{ left: m.xPct + '%', top: m.yPct + '%' }"
                @click.stop="toggleMarkerSelect(m.id)"
                :title="`Pin #${markerIndex(m.id)}`"
              >
                <svg width="26" height="26" viewBox="0 0 26 26">
                  <circle
                    cx="13" cy="13" r="10"
                    :fill="selectedMarker === m.id ? '#D98E3F' : '#00000090'"
                    :stroke="selectedMarker === m.id ? '#D98E3F' : '#5FB4A2'"
                    stroke-width="1.5"
                  />
                  <line x1="13" y1="3" x2="13" y2="23" :stroke="selectedMarker === m.id ? '#15120F' : '#5FB4A2'" stroke-width="1" />
                  <line x1="3" y1="13" x2="23" y2="13" :stroke="selectedMarker === m.id ? '#15120F' : '#5FB4A2'" stroke-width="1" />
                </svg>
                <span class="pin-tag" :class="{ active: selectedMarker === m.id }">{{ markerIndex(m.id) }}</span>
              </div>
            </template>

            <!-- crop overlay -->
            <div
              v-if="cropMode"
              class="crop-rect"
              :style="{ left: cropRect.x + '%', top: cropRect.y + '%', width: cropRect.w + '%', height: cropRect.h + '%' }"
              @mousedown="beginDrag('move', $event)"
            >
              <div class="crop-handle nw" @mousedown="beginDrag('nw', $event)" />
              <div class="crop-handle ne" @mousedown="beginDrag('ne', $event)" />
              <div class="crop-handle sw" @mousedown="beginDrag('sw', $event)" />
              <div class="crop-handle se" @mousedown="beginDrag('se', $event)" />
            </div>

            <!-- straighten guide: static rect showing the final crop, plus grid -->
            <div
              v-if="straightenMode"
              class="straighten-guide"
              :style="{ width: straightenGuide.wPct + '%', height: straightenGuide.hPct + '%' }"
            >
              <div class="grid-line v" style="left:33.33%" />
              <div class="grid-line v" style="left:66.66%" />
              <div class="grid-line h" style="top:33.33%" />
              <div class="grid-line h" style="top:66.66%" />
            </div>
          </div>

          <!-- crop tool controls -->
          <div v-if="cropMode" class="tool-panel">
            <span class="tool-panel-label">Drag the corners or the box, then apply.</span>
            <div class="spacer" />
            <ToolButton @click="cancelCrop" label="Cancel" />
            <ToolButton primary @click="applyCrop" label="Apply crop" />
          </div>

          <!-- straighten tool controls -->
          <div v-else-if="straightenMode" class="tool-panel">
            <span class="tool-panel-label">Angle</span>
            <input type="range" min="-45" max="45" step="0.1" v-model.number="straightenAngle" class="slider" />
            <span class="tool-panel-value">{{ straightenAngle.toFixed(1) }}°</span>
            <div class="spacer" />
            <ToolButton @click="cancelStraighten" label="Cancel" />
            <ToolButton primary @click="applyStraighten" label="Apply straighten" />
          </div>

          <!-- normal toolbar -->
          <div v-else class="toolbar">
            <ToolButton :active="markerMode" @click="markerMode = !markerMode" :label="markerMode ? 'Click image to drop pin…' : '＋ Add pin'" />
            <ToolButton @click="fileRef?.click()" label="Replace photo" />
            <ToolButton @click="startCrop" label="Crop" />
            <ToolButton @click="startStraighten" label="Straighten" />
            <ToolButton :active="bwToggle" @click="bwToggle = !bwToggle" label="B&amp;W" />
            <ToolButton @click="undo" :disabled="!edits.length" label="Undo last" />
            <ToolButton @click="resetAll" :disabled="!edits.length && !markers.length" label="Reset" />
            <ToolButton @click="revertToOriginal" label="Revert to original" title="Discard every edit, crop, and straighten — back to the untouched upload" />
            <div class="spacer" />
            <ToolButton :active="showSettings" @click="showSettings = !showSettings" label="Settings" />
            <ToolButton primary @click="saveCopy" label="Save a copy" title="Downloads a new file — never overwrites or modifies the original photo" />
          </div>
          <div v-if="!cropMode && !straightenMode" class="save-hint">
            Saving always exports a new file (<code>{{ originalFileName }}-edited.png</code>) — your original photo is never changed.
          </div>

          <div v-if="showSettings && !cropMode && !straightenMode" class="settings">
            <label class="settings-label">Generative-fill backend URL</label>
            <input v-model="backendUrl" class="settings-input" placeholder="http://localhost:8787" />
            <div class="settings-hint">Run the proxy in <code>/server</code> (holds your API key) — see README.</div>
          </div>

          <!-- Adjust panel: brightness / contrast / color sliders -->
          <div v-if="!cropMode && !straightenMode" class="adjust-panel">
            <div class="label-row">
              ADJUST
              <span class="adjust-reset" @click="resetAdjustments" v-if="brightnessAdj || contrastAdj || colorAdj">reset</span>
            </div>
            <div class="adjust-row">
              <span class="adjust-name">Brightness</span>
              <input type="range" min="-100" max="100" step="1" v-model.number="brightnessAdj" class="slider" />
              <span class="adjust-value">{{ brightnessAdj }}</span>
            </div>
            <div class="adjust-row">
              <span class="adjust-name">Contrast</span>
              <input type="range" min="-100" max="100" step="1" v-model.number="contrastAdj" class="slider" />
              <span class="adjust-value">{{ contrastAdj }}</span>
            </div>
            <div class="adjust-row">
              <span class="adjust-name">Color</span>
              <input type="range" min="-100" max="100" step="1" v-model.number="colorAdj" class="slider" />
              <span class="adjust-value">{{ colorAdj }}</span>
            </div>
          </div>

          <div v-if="markers.length && !cropMode && !straightenMode" class="pin-chips">
            <button
              v-for="m in markers" :key="m.id"
              class="pin-chip" :class="{ active: selectedMarker === m.id }"
              @click="toggleMarkerSelect(m.id)"
            >
              Pin {{ markerIndex(m.id) }}
              <span class="chip-x" @click.stop="removeMarker(m.id)">✕</span>
            </button>
          </div>
        </div>

        <input ref="fileRef" type="file" accept="image/*" class="hidden-input" @change="onFileInputChange" />
      </div>

      <!-- Prompt console -->
      <div class="console-col">
        <div>
          <div class="label-row">
            APPLYING TO —
            <span v-if="selectedMarker !== null" class="target-pin">Pin {{ markerIndex(selectedMarker) }}</span>
            <span v-else class="target-whole">whole image</span>
          </div>
          <textarea
            v-model="promptText"
            @keydown="onPromptKeydown"
            :placeholder="selectedMarker !== null ? 'e.g. \'remove this blemish\' or \'replace this with a sun hat\'' : 'e.g. \'warm this up and add a subtle vignette\''"
            :disabled="!imgEl || cropMode || straightenMode"
            rows="4"
          />
          <div class="prompt-actions">
            <ToolButton primary @click="applyPrompt" :disabled="!imgEl || !promptText.trim() || cropMode || straightenMode" label="Apply prompt ⏎" />
            <ToolButton v-if="selectedMarker !== null" @click="selectedMarker = null" label="Target whole image" />
          </div>
        </div>

        <div>
          <div class="label-row">ENGINES</div>
          <div class="vocab">
            <b>Tone/color</b> (instant, local): brighten, darken, contrast, saturate, warm/cool, blur, vignette, sepia, spotlight.<br />
            <b>Heal</b> (on a pin, local OpenCV): remove, heal, smooth, blemish, clean up.<br />
            <b>AI fill</b> (on a pin, needs backend): replace with, turn into, add a, put a, generate.<br />
            <b>Adjust panel / Crop / Straighten</b>: direct manual controls, no prompt needed.
          </div>
        </div>

        <div class="log-col">
          <div class="label-row">DEVELOPING LOG <span v-if="edits.length">({{ edits.length }})</span></div>
          <div class="log-scroll">
            <div v-if="!edits.length" class="log-empty">No adjustments yet. Type a prompt above and apply it.</div>
            <div
              v-for="(e, revIdx) in reversedEdits" :key="e.id"
              class="log-entry" :class="{ unmatched: !e.matched, error: e.status === 'error' }"
            >
              <span class="log-index">{{ String(edits.length - revIdx).padStart(2, '0') }}</span>
              <div class="log-body">
                <div class="log-desc">
                  <span class="log-badge" :class="e.engine">{{ engineLabel(e) }}</span>
                  <span v-if="e.status === 'pending'" class="log-pending">working…</span>
                  <span v-else-if="e.status === 'error'" class="log-error-text">{{ e.errorMessage || 'failed' }}</span>
                  <span v-else>{{ e.desc }}</span>
                </div>
                <div class="log-raw">"{{ e.raw }}"</div>
              </div>
              <span class="log-remove" @click="removeEdit(e.id)">✕</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.app { font-family: 'Inter', sans-serif; background: #15120F; min-height: 100vh; color: #EDE6DA; }
.header { border-bottom: 1px solid #3A322A; padding: 18px 28px; display: flex; align-items: baseline; justify-content: space-between; }
.brand { display: flex; align-items: baseline; gap: 12px; }
.brand-title { font-family: 'Fraunces', serif; font-size: 24px; font-weight: 600; letter-spacing: 0.5px; }
.brand-sub { font-family: 'IBM Plex Mono', monospace; font-size: 11px; color: #9C9184; letter-spacing: 1px; }
.flash { font-family: 'IBM Plex Mono', monospace; font-size: 12px; color: #D98E3F; }

.layout { display: flex; flex-wrap: wrap; }
.canvas-col { flex: 1 1 560px; padding: 24px; min-width: 320px; }

.dropzone { border: 1px dashed #3A322A; border-radius: 4px; height: 480px; display: flex; align-items: center; justify-content: center; flex-direction: column; cursor: pointer; gap: 10px; background: #1B1712; }
.dropzone-title { font-family: 'Fraunces', serif; font-size: 20px; }
.dropzone-sub { font-family: 'IBM Plex Mono', monospace; font-size: 12px; color: #9C9184; }

.canvas-wrap { position: relative; width: 100%; line-height: 0; border: 1px solid #3A322A; background: #000; overflow: hidden; }
.canvas-wrap canvas { width: 100%; height: auto; display: block; cursor: default; transition: transform 0.05s linear; }
.canvas-wrap canvas.crosshair { cursor: crosshair; }

.pin { position: absolute; transform: translate(-50%, -50%); width: 26px; height: 26px; display: flex; align-items: center; justify-content: center; cursor: pointer; transition: transform .15s ease; }
.pin:hover { transform: translate(-50%, -50%) scale(1.15); }
.pin.pending { animation: pulse 1.1s ease-in-out infinite; }
@keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.45; } }
.pin-tag { position: absolute; top: -2px; right: -6px; font-family: 'IBM Plex Mono', monospace; font-size: 10px; background: #15120F; color: #EDE6DA; border: 1px solid #3A322A; border-radius: 8px; padding: 0 4px; }
.pin-tag.active { color: #D98E3F; }

.crop-rect { position: absolute; border: 1px solid #D98E3F; box-shadow: 0 0 0 2000px rgba(0,0,0,0.65); cursor: move; }
.crop-handle { position: absolute; width: 12px; height: 12px; background: #D98E3F; border-radius: 2px; }
.crop-handle.nw { left: -6px; top: -6px; cursor: nwse-resize; }
.crop-handle.ne { right: -6px; top: -6px; cursor: nesw-resize; }
.crop-handle.sw { left: -6px; bottom: -6px; cursor: nesw-resize; }
.crop-handle.se { right: -6px; bottom: -6px; cursor: nwse-resize; }

.straighten-guide { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); border: 1px solid #D98E3F; pointer-events: none; }
.grid-line { position: absolute; background: rgba(217,142,63,0.5); }
.grid-line.v { top: 0; bottom: 0; width: 1px; }
.grid-line.h { left: 0; right: 0; height: 1px; }

.tool-panel { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 12px; align-items: center; background: #1B1712; border: 1px solid #3A322A; border-radius: 4px; padding: 10px 12px; }
.tool-panel-label { font-family: 'IBM Plex Mono', monospace; font-size: 11.5px; color: #9C9184; }
.tool-panel-value { font-family: 'IBM Plex Mono', monospace; font-size: 12px; color: #D98E3F; min-width: 42px; text-align: right; }

.toolbar { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; align-items: center; }
.spacer { flex: 1; }

.save-hint { font-family: 'IBM Plex Mono', monospace; font-size: 10.5px; color: #6b6459; margin-top: 8px; }
.save-hint code { color: #9C9184; }

.slider { flex: 1; accent-color: #D98E3F; }

.adjust-panel { margin-top: 16px; border: 1px solid #3A322A; border-radius: 4px; padding: 12px 14px; background: #1B1712; display: flex; flex-direction: column; gap: 8px; }
.adjust-reset { float: right; cursor: pointer; color: #D98E3F; font-family: 'IBM Plex Mono', monospace; font-size: 10.5px; }
.adjust-row { display: flex; align-items: center; gap: 10px; }
.adjust-name { font-size: 12.5px; width: 74px; flex-shrink: 0; }
.adjust-value { font-family: 'IBM Plex Mono', monospace; font-size: 11.5px; color: #9C9184; width: 30px; text-align: right; }

.settings { margin-top: 12px; border: 1px solid #3A322A; border-radius: 4px; padding: 12px; background: #1B1712; }
.settings-label { display: block; font-family: 'IBM Plex Mono', monospace; font-size: 11px; color: #9C9184; margin-bottom: 6px; }
.settings-input { width: 100%; background: #15120F; border: 1px solid #3A322A; border-radius: 3px; padding: 7px 9px; color: #EDE6DA; font-family: 'IBM Plex Mono', monospace; font-size: 12px; }
.settings-hint { font-size: 11px; color: #6b6459; margin-top: 6px; }
.settings-hint code { color: #9C9184; }

.pin-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 12px; }
.pin-chip { font-family: 'IBM Plex Mono', monospace; font-size: 11px; padding: 5px 9px; border-radius: 3px; border: 1px solid #3A322A; background: transparent; color: #9C9184; cursor: pointer; display: flex; align-items: center; gap: 6px; }
.pin-chip.active { border-color: #D98E3F; background: #D98E3F22; color: #D98E3F; }
.chip-x { opacity: 0.6; }

.hidden-input { display: none; }

.console-col { flex: 0 0 380px; border-left: 1px solid #3A322A; padding: 24px; min-width: 300px; display: flex; flex-direction: column; gap: 16px; }
.label-row { font-family: 'IBM Plex Mono', monospace; font-size: 11px; color: #9C9184; margin-bottom: 6px; letter-spacing: 0.5px; }
.target-pin { color: #D98E3F; }
.target-whole { color: #5FB4A2; }

textarea { width: 100%; background: #1B1712; border: 1px solid #3A322A; border-radius: 4px; padding: 10px; color: #EDE6DA; font-family: 'Inter', sans-serif; font-size: 13px; resize: vertical; }
textarea:focus { outline: none; border-color: #D98E3F; }
textarea:disabled { opacity: 0.5; }

.prompt-actions { display: flex; gap: 8px; margin-top: 8px; }

.vocab { font-size: 12px; color: #9C9184; line-height: 1.7; }
.vocab b { color: #EDE6DA; }

.log-col { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.log-scroll { overflow-y: auto; max-height: 340px; display: flex; flex-direction: column; gap: 6px; }
.log-empty { font-size: 12px; color: #6b6459; font-style: italic; }
.log-entry { border: 1px solid #3A322A; border-radius: 4px; padding: 8px 10px; background: #1B1712; display: flex; gap: 8px; align-items: flex-start; }
.log-entry.unmatched { background: #241C16; }
.log-entry.error { border-color: #C1554A55; }
.log-index { font-family: 'IBM Plex Mono', monospace; font-size: 11px; color: #6b6459; min-width: 18px; }
.log-body { flex: 1; }
.log-desc { font-size: 12.5px; }
.log-badge { font-family: 'IBM Plex Mono', monospace; font-size: 10px; padding: 1px 5px; border-radius: 2px; margin-right: 6px; }
.log-badge.filter { background: #D98E3F22; color: #D98E3F; }
.log-badge.opencv { background: #5FB4A222; color: #5FB4A2; }
.log-badge.generative { background: #B889D922; color: #B889D9; }
.log-badge.commit { background: #EDE6DA22; color: #EDE6DA; }
.log-raw { font-family: 'IBM Plex Mono', monospace; font-size: 10.5px; color: #6b6459; margin-top: 3px; }
.log-pending { color: #D98E3F; font-style: italic; }
.log-error-text { color: #C1554A; }
.log-remove { cursor: pointer; color: #6b6459; font-size: 12px; }
</style>
