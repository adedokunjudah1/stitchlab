import { DesignBuilder } from './design';
import { resample } from './geometry';
import type { Design, Pt } from './types';
import type { Hoop } from './build';
import { mm } from './types';
import { textStrokes } from './fonts';

export function buildTextDesign(
  text: string,
  sizeMm: number,
  hoop: Hoop,
  colorHex: string,
  stitchLengthUnits: number,
  name = 'Text',
): Design {
  const b = new DesignBuilder(name);
  b.thread(colorHex, 'Text');

  const strokes = textStrokes(text || 'A', sizeMm);
  // center in hoop
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const st of strokes) {
    for (const p of st) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  }
  const w = Number.isFinite(minX) ? maxX - minX : 0;
  const h = Number.isFinite(minY) ? maxY - minY : 0;
  const offX = (hoop.widthMm * 10 - w) / 2 - (Number.isFinite(minX) ? minX : 0);
  const offY = (hoop.heightMm * 10 - h) / 2 - (Number.isFinite(minY) ? minY : 0);

  for (const st of strokes) {
    const pts = st.map((p) => ({ x: p.x + offX, y: p.y + offY }));
    if (pts.length < 2) continue;
    b.path(resample(pts, stitchLengthUnits));
  }

  b.end();
  return b.build();
}
