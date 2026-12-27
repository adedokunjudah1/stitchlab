import { DesignBuilder } from './design';
import { tatamiRows } from './fill';
import { closedPath, insetPolygon, polygonArea, resample } from './geometry';
import type { Design, Pt } from './types';
import type { Hoop } from './build';
import { mm, PPMM } from './types';

export interface ImageDigitizeOptions {
  maxColors: number;
  minAreaPx: number;
  rowSpacingMm: number;
  stitchLengthMm: number;
  angleDeg: number;
}

const DIRS = [[1, 0], [1, -1], [0, -1], [-1, -1], [-1, 0], [-1, 1], [0, 1], [1, 1]];

function traceContour(mask: Uint8Array, w: number, h: number): number[][] {
  // find topmost-leftmost foreground
  let sx = -1;
  let sy = -1;
  outer: for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (mask[y * w + x]) {
        sx = x;
        sy = y;
        break outer;
      }
    }
  }
  if (sx < 0) return [];

  const contour: number[][] = [];
  let x = sx;
  let y = sy;
  let prevDir = 4;
  let steps = 0;
  const maxSteps = w * h * 8;
  do {
    contour.push([x, y]);
    let found = -1;
    for (let i = 1; i <= 8; i++) {
      const d = (prevDir + i) % 8;
      const nx = x + DIRS[d][0];
      const ny = y + DIRS[d][1];
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      if (mask[ny * w + nx]) {
        found = d;
        break;
      }
    }
    if (found === -1) break;
    x += DIRS[found][0];
    y += DIRS[found][1];
    prevDir = (found + 4) % 8;
    prevDir = (prevDir + 1) % 8;
    steps++;
  } while (!(x === sx && y === sy) && steps < maxSteps);

  if (contour.length > 0) {
    const last = contour[contour.length - 1];
    if (last[0] !== sx || last[1] !== sy) contour.push([sx, sy]);
  }
  return contour;
}

function components(mask: Uint8Array, w: number, h: number): Uint8Array[] {
  const visited = new Uint8Array(w * h);
  const result: Uint8Array[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      if (!mask[idx] || visited[idx]) continue;
      // BFS
      const comp = new Uint8Array(w * h);
      const queue: number[] = [idx];
      visited[idx] = 1;
      comp[idx] = 1;
      while (queue.length) {
        const cur = queue.shift() as number;
        const cx = cur % w;
        const cy = (cur / w) | 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
            const ni = ny * w + nx;
            if (mask[ni] && !visited[ni]) {
              visited[ni] = 1;
              comp[ni] = 1;
              queue.push(ni);
            }
          }
        }
      }
      result.push(comp);
    }
  }
  return result;
}

function rdp(points: number[][], eps: number): number[][] {
  if (points.length < 3) return points.slice();
  // find point with max distance to line first-last
  const first = points[0];
  const last = points[points.length - 1];
  let maxD = 0;
  let maxI = 0;
  const dx = last[0] - first[0];
  const dy = last[1] - first[1];
  const len = Math.hypot(dx, dy) || 1;
  for (let i = 1; i < points.length - 1; i++) {
    const d = Math.abs((points[i][0] - first[0]) * dy - (points[i][1] - first[1]) * dx) / len;
    if (d > maxD) {
      maxD = d;
      maxI = i;
    }
  }
  if (maxD > eps) {
    const left = rdp(points.slice(0, maxI + 1), eps);
    const right = rdp(points.slice(maxI), eps);
    return left.slice(0, -1).concat(right);
  }
  return [first, last];
}

function kmeans(pixels: number[][], k: number, iters = 8): { centers: number[][]; labels: number[] } {
  const n = pixels.length;
  if (n === 0) return { centers: [], labels: [] };
  k = Math.max(1, Math.min(k, n));
  // seed
  const centers: number[][] = [];
  for (let i = 0; i < k; i++) {
    const idx = Math.floor((i / k) * n);
    centers.push([...pixels[idx]]);
  }
  const labels = new Array(n).fill(0);
  for (let iter = 0; iter < iters; iter++) {
    // assign
    for (let i = 0; i < n; i++) {
      let best = 0;
      let bestD = Infinity;
      for (let c = 0; c < k; c++) {
        const d =
          (pixels[i][0] - centers[c][0]) ** 2 +
          (pixels[i][1] - centers[c][1]) ** 2 +
          (pixels[i][2] - centers[c][2]) ** 2;
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      labels[i] = best;
    }
    // update
    const sums = Array.from({ length: k }, () => [0, 0, 0]);
    const counts = new Array(k).fill(0);
    for (let i = 0; i < n; i++) {
      const c = labels[i];
      sums[c][0] += pixels[i][0];
      sums[c][1] += pixels[i][1];
      sums[c][2] += pixels[i][2];
      counts[c]++;
    }
    for (let c = 0; c < k; c++) {
      if (counts[c] > 0) {
        centers[c] = [sums[c][0] / counts[c], sums[c][1] / counts[c], sums[c][2] / counts[c]];
      }
    }
  }
  return { centers, labels };
}

function toHex(rgb: number[]): string {
  const r = Math.max(0, Math.min(255, Math.round(rgb[0])));
  const g = Math.max(0, Math.min(255, Math.round(rgb[1])));
  const b = Math.max(0, Math.min(255, Math.round(rgb[2])));
  return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
}

export function digitizeImage(
  img: ImageData,
  opts: ImageDigitizeOptions,
  hoop: Hoop,
  name = 'Imported image',
): Design {
  // Downscale
  const maxW = 160;
  const scale0 = Math.min(1, maxW / img.width);
  const w = Math.max(1, Math.round(img.width * scale0));
  const h = Math.max(1, Math.round(img.height * scale0));

  const pixels: number[][] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sx = Math.floor((x / w) * img.width);
      const sy = Math.floor((y / h) * img.height);
      const i = (sy * img.width + sx) * 4;
      pixels.push([img.data[i], img.data[i + 1], img.data[i + 2]]);
    }
  }

  const { centers, labels } = kmeans(pixels, opts.maxColors);
  // count per cluster
  const counts = new Array(centers.length).fill(0);
  for (const l of labels) counts[l]++;

  // sort clusters by count desc
  const order = centers
    .map((_, i) => i)
    .sort((a, b) => counts[b] - counts[a]);

  const b = new DesignBuilder(name);

  const pxToUnits = (Math.min(hoop.widthMm, hoop.heightMm) * 0.9 * PPMM) / Math.max(w, h);
  const offX = (hoop.widthMm * PPMM - w * pxToUnits) / 2;
  const offY = (hoop.heightMm * PPMM - h * pxToUnits) / 2;

  const largeThreshold = 400;

  for (const ci of order) {
    if (counts[ci] < opts.minAreaPx) continue;
    const hex = toHex(centers[ci]);
    b.thread(hex, `Color ${ci + 1}`);

    // build mask for this cluster
    const mask = new Uint8Array(w * h);
    for (let i = 0; i < pixels.length; i++) {
      if (labels[i] === ci) mask[i] = 1;
    }

    for (const comp of components(mask, w, h)) {
      const contourPx = traceContour(comp, w, h);
      if (contourPx.length < 4) continue;

      // convert to machine coords
      const poly: Pt[] = contourPx.map(([px, py]) => ({
        x: offX + (px + 0.5) * pxToUnits,
        y: offi + (py + 0.5) * pxToUnits,
      }));

      // drop closing duplicate so RDP works on an open ring
      const ring =
        poly.length > 2 &&
        poly[0].x === poly[poly.length - 1].x &&
        poly[0].y === poly[poly.length - 1].y
          ? poly.slice(0, -1)
          : poly;

      // simplify
      const simplified = rdp(
        ring.map((p) => [p.x, p.y]),
        Math.max(2, pxToUnits * 0.15),
      ).map(([x, y]) => ({ x, y }));
      if (simplified.length < 3) continue;

      const areaPx = polygonArea(contourPx.map(([x, y]) => ({ x, y })));
      // scale area to px^2 (already px)
      if (areaPx < opts.minAreaPx) continue;

      if (areaPx >= largeThreshold) {
        // region for preview
        b.region(simplified, hex);
        if (opts.rowSpacingMm > 0) {
          const fillPoly = insetPolygon(simplified, pxToUnits * 0.6);
          const rows = tatamiRows(fillPoly, {
            rowSpacing: mm(opts.rowSpacingMm),
            stitchLength: mm(opts.stitchLengthMm),
            angleDeg: opts.angleDeg,
          });
          for (const row of rows) b.path(row as Pt[]);
        }
        // outline
        b.lift();
        b.path(resample(closedPath(simplified), mm(opts.stitchLengthMm)));
      } else {
        b.path(resample(closedPath(simplified), mm(opts.stitchLengthMm)));
      }
    }
  }

  b.end();
  return b.build();
}
