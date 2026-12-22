// Orthogonal wire geometry: obstacle-aware routing, bend editing and SVG path output.
import type { Direction, Point, Rect } from './types.ts';

export interface RouteEnd {
  point: Point;
  direction?: Direction;
  /** Body the end belongs to; the wire clears it before turning. */
  rect?: Rect;
}

const MARGIN = 15;
const BEND = 40;
const STEP: Record<Direction, Point> = {
  right: { x: 1, y: 0 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  up: { x: 0, y: -1 },
};
const DIRS: Direction[] = ['right', 'down', 'left', 'up'];

function stub({ point: p, direction, rect }: RouteEnd): Point {
  if (!direction) return p;
  const r = rect ?? { ...p, w: 0, h: 0 };
  switch (direction) {
    case 'left':
      return { x: r.x - MARGIN, y: p.y };
    case 'right':
      return { x: r.x + r.w + MARGIN, y: p.y };
    case 'up':
      return { x: p.x, y: r.y - MARGIN };
    case 'down':
      return { x: p.x, y: r.y + r.h + MARGIN };
  }
}

/** Drops duplicate and collinear points, and squares off any diagonal. */
export function normalize(points: Point[]): Point[] {
  const square: Point[] = [];
  for (const p of points) {
    const q = square.at(-1);
    if (q && q.x === p.x && q.y === p.y) continue;
    if (q && q.x !== p.x && q.y !== p.y) square.push({ x: p.x, y: q.y });
    square.push({ x: p.x, y: p.y });
  }
  const out: Point[] = [];
  for (const p of square) {
    while (out.length > 1) {
      const [a, b] = out.slice(-2);
      if ((a.x === b.x && b.x === p.x) || (a.y === b.y && b.y === p.y)) out.pop();
      else break;
    }
    const q = out.at(-1);
    if (!q || q.x !== p.x || q.y !== p.y) out.push(p);
  }
  return out;
}

/**
 * Cheapest orthogonal path (A* over lines derived from the obstacles). Length,
 * bends, running over components, overlapping other wires and crossing them
 * all cost, so a path always exists. Returns the bends between the two ends.
 * `coarse` uses fewer lanes, for live feedback while dragging.
 */
export function autoRoute(from: RouteEnd, to: RouteEnd, obstacles: Rect[], occupied: Point[][], coarse = false): Point[] {
  const a = stub(from);
  const b = stub(to);
  const lanes = coarse ? [MARGIN] : [MARGIN, 30, 45];
  const xs = new Set([a.x, b.x, Math.round((a.x + b.x) / 20) * 10]);
  const ys = new Set([a.y, b.y, Math.round((a.y + b.y) / 20) * 10]);
  for (const r of obstacles) {
    for (const m of lanes) {
      xs.add(r.x - m).add(r.x + r.w + m);
      ys.add(r.y - m).add(r.y + r.h + m);
    }
  }
  const X = [...xs].sort((p, q) => p - q);
  const Y = [...ys].sort((p, q) => p - q);
  const nx = X.length;

  // Segments of existing wires by orientation: [fixed coordinate, low, high].
  const hSegs: number[][] = [];
  const vSegs: number[][] = [];
  for (const pts of occupied) {
    for (let i = 1; i < pts.length; i++) {
      const [p, q] = [pts[i - 1], pts[i]];
      if (p.y === q.y) hSegs.push([p.y, Math.min(p.x, q.x), Math.max(p.x, q.x)]);
      else vSegs.push([p.x, Math.min(p.y, q.y), Math.max(p.y, q.y)]);
    }
  }
  const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
  const edge = (fixed: number, lo: number, hi: number, horizontal: boolean): number => {
    let cost = hi - lo;
    for (const r of obstacles) {
      const [f0, f1, l0, l1] = horizontal
        ? [r.y - 8, r.y + r.h + 8, r.x - 8, r.x + r.w + 8]
        : [r.x - 8, r.x + r.w + 8, r.y - 8, r.y + r.h + 8];
      if (fixed > f0 && fixed < f1) cost += 20 * overlap(lo, hi, l0, l1);
    }
    for (const [f, s0, s1] of horizontal ? hSegs : vSegs) {
      if (Math.abs(f - fixed) < 12) cost += 8 * overlap(lo, hi, s0 - 4, s1 + 4);
    }
    for (const [f, s0, s1] of horizontal ? vSegs : hSegs) {
      if (f > lo && f <= hi && fixed > s0 && fixed < s1) cost += 25;
    }
    return cost;
  };
  const hCost = new Float64Array(nx * Y.length).fill(-1);
  const vCost = new Float64Array(nx * Y.length).fill(-1);

  const start = Y.indexOf(a.y) * nx + X.indexOf(a.x);
  const goal = Y.indexOf(b.y) * nx + X.indexOf(b.x);
  const best = new Float64Array(nx * Y.length * 4).fill(Infinity);
  const prev = new Int32Array(best.length).fill(-1);
  const heap = new Heap();
  const guess = (cell: number) => Math.abs(X[cell % nx] - b.x) + Math.abs(Y[Math.floor(cell / nx)] - b.y);
  const outDir = from.direction ? DIRS.indexOf(from.direction) : -1;
  // Direction of travel when arriving at the far terminal.
  const inDir = to.direction ? (DIRS.indexOf(to.direction) + 2) % 4 : -1;
  for (let d = 0; d < 4; d++) {
    if (outDir >= 0 && d !== outDir) continue;
    best[start * 4 + d] = 0;
    heap.push(start * 4 + d, guess(start));
  }

  let end = -1;
  let endCost = Infinity;
  for (let item = heap.pop(); item; item = heap.pop()) {
    if (item.priority >= endCost) break;
    const state = item.value;
    const cell = state >> 2;
    const dir = state & 3;
    const cost = best[state];
    if (item.priority > cost + guess(cell) + 1e-6) continue;
    if (cell === goal) {
      const turn = inDir < 0 || dir === inDir ? 0 : (dir + 2) % 4 === inDir ? 1000 : BEND;
      if (cost + turn < endCost) [end, endCost] = [state, cost + turn];
    }
    const xi = cell % nx;
    const yi = (cell - xi) / nx;
    for (let d = 0; d < 4; d++) {
      if ((d + 2) % 4 === dir) continue;
      const nxi = xi + STEP[DIRS[d]].x;
      const nyi = yi + STEP[DIRS[d]].y;
      if (nxi < 0 || nyi < 0 || nxi >= nx || nyi >= Y.length) continue;
      const horizontal = d % 2 === 0;
      const slot = Math.min(yi, nyi) * nx + Math.min(xi, nxi);
      const costs = horizontal ? hCost : vCost;
      if (costs[slot] < 0) {
        costs[slot] = horizontal
          ? edge(Y[yi], X[Math.min(xi, nxi)], X[Math.max(xi, nxi)], true)
          : edge(X[xi], Y[Math.min(yi, nyi)], Y[Math.max(yi, nyi)], false);
      }
      const next = (nyi * nx + nxi) * 4 + d;
      const total = cost + costs[slot] + (d === dir ? 0 : BEND);
      if (total < best[next]) {
        best[next] = total;
        prev[next] = state;
        heap.push(next, total + guess(next >> 2));
      }
    }
  }

  const path: Point[] = [];
  for (let s = end; s >= 0; s = prev[s]) {
    const cell = s >> 2;
    path.unshift({ x: X[cell % nx], y: Y[Math.floor(cell / nx)] });
  }
  return normalize([from.point, ...path, to.point]).slice(1, -1);
}

class Heap {
  private items: { value: number; priority: number }[] = [];

  push(value: number, priority: number): void {
    const a = this.items;
    let i = a.push({ value, priority }) - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (a[parent].priority <= a[i].priority) break;
      [a[parent], a[i]] = [a[i], a[parent]];
      i = parent;
    }
  }

  pop(): { value: number; priority: number } | undefined {
    const a = this.items;
    const top = a[0];
    const last = a.pop();
    if (last && a.length) {
      a[0] = last;
      for (let i = 0; ; ) {
        const l = 2 * i + 1;
        let m = i;
        if (l < a.length && a[l].priority < a[m].priority) m = l;
        if (l + 1 < a.length && a[l + 1].priority < a[m].priority) m = l + 1;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

/** Moves the first point of a hand-shaped wire by a delta, stretching the segments next to it. */
export function moveStart(points: Point[], dx: number, dy: number): Point[] {
  const out = points.map((p) => ({ ...p }));
  const horizontal = out[0].y === out[1].y;
  out[0].x += dx;
  out[0].y += dy;
  if (out.length > 2) {
    if (horizontal) out[1].y += dy;
    else out[1].x += dx;
  }
  return normalize(out);
}

/** Slides segment `i` sideways to `target`, adding short stubs when it touches a terminal. */
export function moveSegment(points: Point[], i: number, target: Point): Point[] {
  const pts = points.map((p) => ({ ...p }));
  const horizontal = pts[i].y === pts[i + 1].y;
  const toward = (p: Point, q: Point): Point => {
    const len = Math.abs(q.x - p.x) + Math.abs(q.y - p.y);
    const d = Math.min(20, len / 3);
    return { x: p.x + Math.sign(q.x - p.x) * d, y: p.y + Math.sign(q.y - p.y) * d };
  };
  if (i + 1 === pts.length - 1) {
    const s = toward(pts[i + 1], pts[i]);
    pts.splice(i + 1, 0, s, { ...s });
  }
  if (i === 0) {
    const s = toward(pts[0], pts[1]);
    pts.splice(1, 0, s, { ...s });
    i = 2;
  }
  for (const p of [pts[i], pts[i + 1]]) {
    if (horizontal) p.y = target.y;
    else p.x = target.x;
  }
  return normalize(pts);
}

/** Closest position on a polyline, with the index of its segment. */
export function nearestOnPath(points: Point[], p: Point): { point: Point; segment: number; distance: number } {
  let best = { point: points[0], segment: 0, distance: Infinity };
  for (let i = 0; i + 1 < points.length; i++) {
    const [a, b] = [points[i], points[i + 1]];
    const clamp = (v: number, s: number, t: number) => Math.max(Math.min(s, t), Math.min(Math.max(s, t), v));
    const point = { x: clamp(p.x, a.x, b.x), y: clamp(p.y, a.y, b.y) };
    const distance = Math.hypot(point.x - p.x, point.y - p.y);
    if (distance < best.distance) best = { point, segment: i, distance };
  }
  return best;
}

export function pathHitsRect(points: Point[], r: Rect): boolean {
  return points.slice(1).some((q, i) => {
    const p = points[i];
    return (
      Math.max(p.x, q.x) > r.x && Math.min(p.x, q.x) < r.x + r.w && Math.max(p.y, q.y) > r.y && Math.min(p.y, q.y) < r.y + r.h
    );
  });
}

const HOP = 7;
const CORNER = 10;

/** X positions where each horizontal segment of `points` crosses a vertical of another wire. */
export function findHops(points: Point[], others: Point[][]): number[][] {
  return points.slice(1).map((q, i) => {
    const p = points[i];
    if (p.y !== q.y) return [];
    const [lo, hi] = [Math.min(p.x, q.x) + CORNER + HOP, Math.max(p.x, q.x) - CORNER - HOP];
    const hits: number[] = [];
    for (const o of others) {
      for (let j = 1; j < o.length; j++) {
        const [s, t] = [o[j - 1], o[j]];
        if (s.x !== t.x || s.x < lo || s.x > hi) continue;
        if (Math.min(s.y, t.y) < p.y - 5 && Math.max(s.y, t.y) > p.y + 5) hits.push(s.x);
      }
    }
    hits.sort((m, n) => m - n);
    return hits.filter((x, k) => k === 0 || x - hits[k - 1] >= HOP * 2);
  });
}

/** SVG path with rounded corners, and a small bridge at every hop. */
export function pathData(points: Point[], hops: number[][] = []): string {
  let d = `M${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length; i++) {
    const [p, q, next] = [points[i - 1], points[i], points[i + 1]];
    const dir = Math.sign(q.x - p.x);
    const xs = hops[i - 1] ?? [];
    for (const x of dir < 0 ? [...xs].reverse() : xs) {
      d += `H${x - dir * HOP}a${HOP} ${HOP} 0 0 ${dir > 0 ? 1 : 0} ${dir * HOP * 2} 0`;
    }
    if (!next) {
      d += `L${q.x} ${q.y}`;
      break;
    }
    const len = (s: Point, t: Point) => Math.abs(s.x - t.x) + Math.abs(s.y - t.y);
    const r = Math.min(CORNER, len(p, q) / 2, len(q, next) / 2);
    const before = { x: q.x - Math.sign(q.x - p.x) * r, y: q.y - Math.sign(q.y - p.y) * r };
    const after = { x: q.x + Math.sign(next.x - q.x) * r, y: q.y + Math.sign(next.y - q.y) * r };
    d += `L${before.x} ${before.y}Q${q.x} ${q.y} ${after.x} ${after.y}`;
  }
  return d;
}
