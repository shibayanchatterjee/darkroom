import { loadOpenCv } from "./opencvLoader";

/**
 * Runs classical inpainting (cv.inpaint, Telea algorithm) on a circular
 * region of the image. Unlike a blur mask, this reconstructs texture from
 * the surrounding pixels — genuinely removing small blemishes/spots rather
 * than just softening them.
 *
 * Caveat: without a segmentation model (e.g. SAM) we don't know the true
 * extent of the object under the pin, so the "damaged" region we hand to
 * OpenCV is just the marker's circular neighborhood. That works well for
 * small, roughly-round imperfections (blemishes, dust spots, stray hairs)
 * and works poorly for large or oddly-shaped objects — those need the
 * generative-fill engine instead.
 */
export async function inpaintCircle(
  source: HTMLImageElement,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radiusPx: number,
  onProgress?: (msg: string) => void
): Promise<HTMLCanvasElement> {
  const cv = await loadOpenCv(onProgress);

  const srcCanvas = document.createElement("canvas");
  srcCanvas.width = width;
  srcCanvas.height = height;
  const sctx = srcCanvas.getContext("2d");
  if (!sctx) throw new Error("Could not get 2D context for inpaint source");
  sctx.drawImage(source, 0, 0, width, height);

  const src = cv.imread(srcCanvas);
  const mask = new cv.Mat.zeros(height, width, cv.CV_8UC1);
  cv.circle(mask, new cv.Point(Math.round(cx), Math.round(cy)), Math.round(radiusPx), new cv.Scalar(255), -1);

  const dst = new cv.Mat();
  const inpaintRadius = Math.max(3, radiusPx * 0.35);
  cv.inpaint(src, mask, dst, inpaintRadius, cv.INPAINT_TELEA);

  const outCanvas = document.createElement("canvas");
  outCanvas.width = width;
  outCanvas.height = height;
  cv.imshow(outCanvas, dst);

  src.delete();
  mask.delete();
  dst.delete();

  return outCanvas;
}
