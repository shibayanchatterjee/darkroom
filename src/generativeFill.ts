import type { Marker } from "./types";

/**
 * Sends the full image, a circular mask around the pin, and the prompt to
 * our backend proxy (see /server), which forwards to the diffusion
 * provider. The API key never touches the browser.
 *
 * The mask here is a plain circle — a reasonable stand-in for a real
 * segmentation mask. Swapping in Segment Anything (SAM) to trace the
 * actual object boundary under the pin is the natural next upgrade; see
 * README for notes on wiring that in.
 */
export async function requestGenerativeFill(
  image: HTMLImageElement,
  width: number,
  height: number,
  marker: Marker,
  radiusPct: number,
  prompt: string,
  backendUrl: string
): Promise<string> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not get 2D context");
  ctx.drawImage(image, 0, 0, width, height);
  const imageDataUrl = canvas.toDataURL("image/png");

  const cx = (marker.xPct / 100) * width;
  const cy = (marker.yPct / 100) * height;
  const radius = (radiusPct / 100) * Math.max(width, height);

  const maskCanvas = document.createElement("canvas");
  maskCanvas.width = width;
  maskCanvas.height = height;
  const mctx = maskCanvas.getContext("2d");
  if (!mctx) throw new Error("Could not get 2D context for mask");
  mctx.fillStyle = "black";
  mctx.fillRect(0, 0, width, height);
  mctx.fillStyle = "white";
  mctx.beginPath();
  mctx.arc(cx, cy, radius, 0, Math.PI * 2);
  mctx.fill();
  const maskDataUrl = maskCanvas.toDataURL("image/png");

  const res = await fetch(`${backendUrl.replace(/\/$/, "")}/api/generative-fill`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ image: imageDataUrl, mask: maskDataUrl, prompt }),
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(body.error || `Generative fill failed (${res.status})`);
  }

  const data = (await res.json()) as { image: string };
  return data.image;
}
