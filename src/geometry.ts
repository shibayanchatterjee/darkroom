export interface RectSize {
  w: number;
  h: number;
}

/**
 * Largest axis-aligned rectangle that still fits entirely inside a w×h
 * rectangle after it has been rotated by angleRad. This is the standard
 * trick "straighten" tools use to auto-crop away the empty triangular
 * corners a rotation leaves behind.
 */
export function largestInteriorRect(w: number, h: number, angleRad: number): RectSize {
  let angle = Math.abs(angleRad) % Math.PI;
  if (angle > Math.PI / 2) angle = Math.PI - angle;

  const widthIsLonger = w >= h;
  const longSide = widthIsLonger ? w : h;
  const shortSide = widthIsLonger ? h : w;

  const sinA = Math.sin(angle);
  const cosA = Math.cos(angle);

  if (shortSide <= 2 * sinA * cosA * longSide + 1e-9) {
    // Degenerate case: shape is thin enough that the interior rect is
    // pinned to the short side.
    const x = 0.5 * shortSide;
    const wr = widthIsLonger ? x / sinA : x / cosA;
    const hr = widthIsLonger ? x / cosA : x / sinA;
    return { w: Math.min(wr, w), h: Math.min(hr, h) };
  }

  const cos2A = cosA * cosA - sinA * sinA;
  const wr = (w * cosA - h * sinA) / cos2A;
  const hr = (h * cosA - w * sinA) / cos2A;
  return { w: wr, h: hr };
}

/**
 * Rotates `source` by `angleDeg` around its center and crops to the
 * largest rectangle that contains no empty corners, returning a clean
 * rectangular canvas at the original aspect character (no black triangles).
 */
export function rotateAndCrop(
  source: HTMLImageElement | HTMLCanvasElement,
  srcW: number,
  srcH: number,
  angleDeg: number
): HTMLCanvasElement {
  const angleRad = (angleDeg * Math.PI) / 180;

  const diag = Math.ceil(Math.sqrt(srcW * srcW + srcH * srcH));
  const big = document.createElement("canvas");
  big.width = diag;
  big.height = diag;
  const bctx = big.getContext("2d");
  if (!bctx) throw new Error("Could not get 2D context");
  bctx.translate(diag / 2, diag / 2);
  bctx.rotate(angleRad);
  bctx.drawImage(source, -srcW / 2, -srcH / 2, srcW, srcH);

  const { w: rw, h: rh } = largestInteriorRect(srcW, srcH, angleRad);

  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.round(rw));
  out.height = Math.max(1, Math.round(rh));
  const octx = out.getContext("2d");
  if (!octx) throw new Error("Could not get 2D context");
  const sx = diag / 2 - rw / 2;
  const sy = diag / 2 - rh / 2;
  octx.drawImage(big, sx, sy, rw, rh, 0, 0, out.width, out.height);

  return out;
}
