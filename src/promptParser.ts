import type { GlobalDelta, LocalDelta, ParsedPrompt } from "./types";

function magnitude(text: string): number {
  if (/\b(slightly|a little|a touch|subtle|barely)\b/.test(text)) return 0.5;
  if (/\b(very|a lot|dramatically|strongly|heavily|intense(ly)?|much)\b/.test(text)) return 1.9;
  return 1;
}

function radiusFromText(text: string): number {
  if (/\b(tiny|small|pinpoint|little)\b/.test(text)) return 9;
  if (/\b(wide|large|broad|big)\b/.test(text)) return 32;
  return 18;
}

// Prompts that want *new content generated* — routed to the diffusion backend.
const GENERATIVE_RE = /\b(replace (it|this|him|her)? ?with|turn (it|this) into|make (it|this) (a|an)|add an?|put an?|generate an?|become an?|change (it|this) (into|to)|swap (it|this) for)\b/;

// Prompts that want the existing pixels cleaned up — routed to local OpenCV inpainting.
const OPENCV_RE = /\b(remove|heal|smooth|blemish|spot|clean up|erase|fix|touch up)\b/;

/**
 * Parses a free-text prompt into an engine choice plus the deltas that
 * engine needs. `hasTarget` indicates whether a marker/pin is selected —
 * only pin-targeted prompts can route to opencv/generative engines.
 */
export function parsePrompt(raw: string, hasTarget: boolean): ParsedPrompt {
  const text = raw.toLowerCase();

  // Generative fill takes priority: "remove the vase and put a lamp here"
  // is a fill request, not a cleanup request.
  if (hasTarget && GENERATIVE_RE.test(text)) {
    return {
      desc: `generative fill: "${raw.trim()}"`,
      engine: "generative",
      global: {},
      local: { radius: radiusFromText(text) },
      matched: true,
    };
  }

  if (hasTarget && OPENCV_RE.test(text)) {
    return {
      desc: "healed area (OpenCV inpainting)",
      engine: "opencv",
      global: {},
      local: { radius: radiusFromText(text) },
      matched: true,
    };
  }

  // --- filter engine (tone/color, same as before) ---
  const m = magnitude(text);
  const g: GlobalDelta = {};
  const l: LocalDelta = {};
  const notes: string[] = [];

  const inc = (key: keyof GlobalDelta, base: number) => {
    g[key] = ((g[key] as number) || 1) * Math.pow(base, m);
  };
  const incL = (key: keyof LocalDelta, base: number) => {
    l[key] = ((l[key] as number) || 1) * Math.pow(base, m);
  };

  if (/\b(brighten|brighter|more light|lighten)\b/.test(text) && !/highlight/.test(text)) {
    if (hasTarget) { incL("brightness", 1.28); notes.push("brightened"); }
    else { inc("brightness", 1.22); notes.push("brightened"); }
  }
  if (/\b(darken|darker|dim|underexpose)\b/.test(text)) {
    if (hasTarget) { incL("brightness", 0.78); notes.push("darkened"); }
    else { inc("brightness", 0.82); notes.push("darkened"); }
  }
  if (/contrast/.test(text)) {
    if (/\b(less|reduce|lower|flat|soft)\b.*contrast|contrast.*\b(down|less|reduce)\b/.test(text)) {
      inc("contrast", 0.85); notes.push("reduced contrast");
    } else {
      inc("contrast", 1.2); notes.push("boosted contrast");
    }
  }
  if (/\b(saturat|vivid|vibran|punch(y)? color)\b/.test(text) && !/desaturat/.test(text)) {
    if (hasTarget) { incL("saturate", 1.35); notes.push("more saturated"); }
    else { inc("saturate", 1.3); notes.push("more saturated"); }
  }
  if (/\b(desaturat|muted?|mute|wash(ed)? out|flat color)\b/.test(text)) {
    if (hasTarget) { incL("saturate", 0.55); notes.push("desaturated"); }
    else { inc("saturate", 0.55); notes.push("desaturated"); }
  }
  if (/\bwarm(er|th)?\b/.test(text)) {
    g.hue = (g.hue || 0) - 6 * m;
    g.sepia = (g.sepia || 0) + 0.12 * m;
    notes.push("warmed tone");
  }
  if (/\bcool(er|ness)?\b/.test(text)) {
    g.hue = (g.hue || 0) + 8 * m;
    notes.push("cooled tone");
  }
  if (/\b(blur|soft focus|soften|hazy)\b/.test(text)) {
    if (hasTarget) { l.blur = (l.blur || 0) + 5 * m; notes.push("blurred"); }
    else { g.blur = (g.blur || 0) + 3 * m; notes.push("blurred"); }
  }
  if (/\b(sharpen|crisp(en)?|clarity|clearer)\b/.test(text)) {
    inc("contrast", 1.12);
    inc("saturate", 1.08);
    notes.push("sharpened look");
  }
  if (/\b(black and white|b&w|grayscale|monochrome)\b/.test(text)) {
    g.grayscale = 1;
    notes.push("converted to black & white");
  }
  if (/\b(sepia|vintage|old film|retro|faded)\b/.test(text)) {
    g.sepia = (g.sepia || 0) + 0.45 * m;
    notes.push("vintage sepia");
  }
  if (/\bvignette|darken(ed)? edges|frame the shot\b/.test(text)) {
    g.vignette = (g.vignette || 0) + 0.35 * m;
    notes.push("added vignette");
  }
  if (hasTarget && /\b(spotlight|highlight|draw (the )?eye|focus light)\b/.test(text)) {
    incL("brightness", 1.35);
    incL("saturate", 1.15);
    notes.push("spotlighted area");
  }
  if (hasTarget && /\b(shadow|shade|recede|dim (this|it))\b/.test(text)) {
    incL("brightness", 0.7);
    notes.push("shadowed area");
  }

  const matched = notes.length > 0;
  const desc = matched
    ? notes.join(", ")
    : "no recognized adjustment — try brighten, blur, vintage, contrast, spotlight, remove, or replace…";

  if (hasTarget) l.radius = radiusFromText(text);

  return { desc, engine: "filter", global: g, local: l, matched };
}
