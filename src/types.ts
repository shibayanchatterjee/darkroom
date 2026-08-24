export interface Marker {
  id: number;
  xPct: number;
  yPct: number;
}

export interface GlobalDelta {
  brightness?: number;
  contrast?: number;
  saturate?: number;
  hue?: number;
  sepia?: number;
  grayscale?: number;
  blur?: number;
  vignette?: number;
}

export interface LocalDelta {
  brightness?: number;
  saturate?: number;
  blur?: number;
  radius?: number;
}

export type EditScope = "global" | "local";

/**
 * Which engine produced this edit:
 *  - "filter"      cheap, live, reversible CSS-filter math (brightness/contrast/etc.)
 *  - "opencv"      real classical inpainting (Telea) run locally via OpenCV.js/WASM
 *  - "generative"  diffusion-model fill via the backend proxy (network + API key)
 */
// "commit" marks a destructive flatten (crop/straighten): everything before
// it is baked into new pixels and can no longer be individually undone.
export type EditEngine = "filter" | "opencv" | "generative" | "commit";

export type EditStatus = "pending" | "done" | "error";

export interface Edit {
  id: number;
  scope: EditScope;
  engine: EditEngine;
  markerId?: number;
  delta: GlobalDelta | LocalDelta; // only meaningful when engine === "filter"
  radius?: number;                 // feather radius (% of max dimension) for local/opencv/generative
  desc: string;
  raw: string;
  matched: boolean;
  status: EditStatus;
  errorMessage?: string;
}

export interface ParsedPrompt {
  desc: string;
  engine: EditEngine;
  global: GlobalDelta;
  local: LocalDelta;
  matched: boolean;
}
