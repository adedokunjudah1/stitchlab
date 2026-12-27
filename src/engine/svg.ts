import { DesignBuilder } from './design';
import { resample } from './geometry';
import type { Design, Pt } from './types';
import type { Hoop } from './build';
import { mm } from './types';

interface Cmd {
  type: string;
  args: number[];
}

function tokenize(d: string): Cmd[] {
  const cmds: Cmd[] = [];
  const re = /([MmLlHhVvCcQqZz])\s*([^MmLlHhVvCcQqZz]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(d)) !== null) {
    const type = m[1];
    const nums = m[2].trim().split(/[\s,]+/).filter(Boolean).map(Number);
    if (type === 'Z' || type === 'z') {
      cmds.push({ type, args: [] });
    } else {
      // group args by command arity
      const arity: Record<string, number> = {
        M: 2, m: 2, L: 2, l: 2, H: 1, h: 1, V: 1, v: 1, C: 6, c: 6, Q: 4, q: 4,
      };
      const a = arity[type] || 2;
      for (let i = 0; i < nums.length; i += a) {
        cmds.push({ type, args: nums.slice(i, i + a) });
        if (type === 'M' || type === 'm') {
          // subsequent pairs are lineto
          if (i + a < nums.length) {
            // convert following M-args to L
          }
        }
      }
      // handle implicit lineto after moveto: convert extra M groups to L
      // (already handled by slicing; but type stays M). Fix: if more than one group, change type to L for rest.
      if (nums.length > a) {
        for (let i = a; i < cmds.length; i++) {
          if (cmds[i].type === 'M') cmds[i].type = 'L';
          if (cmds[i].type === 'm') cmds[i].type = 'l';
        }
      }
    }
  }
  return cmds;
}

function sampleQuad(p0: Pt, p1: Pt, p2: Pt, steps = 12): Pt[] {
  const out: Pt[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    out.push({
      x: mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x,
      y: mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y,
    });
  }
  return out;
}

function sampleCubic(p0: Pt, p1: Pt, p2: Pt, p3: Pt, steps = 16): Pt[] {
  const out: Pt[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    out.push({
      x: mt ** 3 * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t ** 3 * p3.x,
      y: mt ** 3 * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t ** 3 * p3.y,
    });
  }
  return out;
}

export function parseSvgPath(d: string): Pt[][] {
  const cmds = tokenize(d);
  const paths: Pt[][] = [];
  let current: Pt[] = [];
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;

  const pushCurrent = () => {
    if (current.length > 1) paths.push(current);
    current = [];
  };

  for (const c of cmds) {
    const t = c.type;
    if (t === 'M' || t === 'm') {
      pushCurrent();
      const [x, y] = c.args;
      if (t === 'm') {
        cx += x;
        cy += y;
      } else {
        cx = x;
        cy = y;
      }
      sx = cx;
      sy = cy;
      current.push({ x: cx, y: cy });
    } else if (t === 'L' || t === 'l') {
      const [x, y] = c.args;
      if (t === 'l') {
        cx += x;
        cy += y;
      } else {
        cx = x;
        cy = y;
      }
      current.push({ x: cx, y: cy });
    } else if (t === 'H' || t === 'h') {
      const [x] = c.args;
      cx = t === 'h' ? cx + x : x;
      current.push({ x: cx, y: cy });
    } else if (t === 'V' || t === 'v') {
      const [y] = c.args;
      cy = t === 'v' ? cy + y : y;
      current.push({ x: cx, y: cy });
    } else if (t === 'C' || t === 'c') {
      const [x1, y1, x2, y2, x, y] = c.args;
      const p0 = { x: cx, y: cy };
      const cp1 = t === 'c' ? { x: cx + x1, y: cy + y1 } : { x: x1, y: y1 };
      const cp2 = t === 'c' ? { x: cx + x2, y: cy + y2 } : { x: x2, y: y2 };
      const p3 = t === 'c' ? { x: cx + x, y: cy + y } : { x, y };
      const samples = sampleCubic(p0, cp1, cp2, p3);
      for (const s of samples) current.push(s);
      cx = p3.x;
      cy = p3.y;
    } else if (t === 'Q' || t === 'q') {
      const [x1, y1, x, y] = c.args;
      const p0 = { x: cx, y: cy };
      const cp = t === 'q' ? { x: cx + x1, y: cy + y1 } : { x: x1, y: y1 };
      const p2 = t === 'q' ? { x: cx + x, y: cy + y } : { x, y };
      const samples = sampleQuad(p0, cp, p2);
      for (const s of samples) current.push(s);
      cx = p2.x;
      cy = p2.y;
    } else if (t === 'Z' || t === 'z') {
      // close path
      if (current.length > 0) {
        current.push({ x: sx, y: sy });
      }
      pushCurrent();
      cx = sx;
      cy = sy;
    }
  }
  pushCurrent();
  return paths;
}

export function buildSvgDesign(
  d: string,
  sizeMm: number,
  hoop: Hoop,
  colorHex: string,
  stitchLengthUnits: number,
  name = 'SVG import',
): Design {
  const b = new DesignBuilder(name);
  b.thread(colorHex, 'SVG');

  const paths = parseSvgPath(d || 'M0,0 L10,0 L10,10 L0,10 Z');

  // bbox
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of paths) {
    for (const pt of p) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
  }
  const w = Number.isFinite(minX) ? maxX - minX : 1;
  const h = Number.isFinite(minY) ? maxY - minY : 1;
  const s = (sizeMm * 10) / Math.max(w, h, 1);
  const offX = (hoop.widthMm * 10 - w * s) / 2 - (Number.isFinite(minX) ? minX * s : 0);
  const offY = (hoop.heightMm * 10 - h * s) / 2 - (Number.isFinite(minY) ? minY * s : 0);

  for (const p of paths) {
    const pts = p.map((pt) => ({ x: pt.x * s + offX, y: pt.y * s + offY }));
    if (pts.length < 2) continue;
    b.path(resample(pts, stitchLengthUnits));
  }

  b.end();
  return b.build();
}
