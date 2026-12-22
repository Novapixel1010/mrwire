// Interactive canvas: owns the open document, selection, view and undo history.
import {
  connectError,
  findPin,
  fromPin,
  inferWireType,
  isSuspicious,
  pinFullError,
  pinPoint,
  samePin,
  toPin,
  wirePoints,
  wiresAt,
} from './model.ts';
import type { PinRef } from './model.ts';
import { autoRoute, moveSegment, moveStart, nearestOnPath, normalize, pathHitsRect } from './routing.ts';
import type { RouteEnd } from './routing.ts';
import { draftWire, labelRect, layout, nameRect, renderScene } from './scene.ts';
import { FONT, LIBRARY, WIRE_STYLE, bodyRect, createComponent, uid } from './svg-library.ts';
import type { ComponentType, DiagramContent, ElectricalComponent, Point, Rect, TextLabel, Wire, WireRole } from './types.ts';

export type Tool = 'select' | 'splice' | 'text';

const GRID = 10;
const SNAP_PX = 18;
const HISTORY = 200;
const snap = (v: number): number => Math.round(v / GRID) * GRID;

type Gesture =
  | { kind: 'pan'; start: Point; view: Point; moved: boolean; clear: boolean }
  | { kind: 'move'; start: Point; origin: string; ids: Set<string>; moved: boolean }
  | { kind: 'segment'; start: Point; wire: Wire; points: Point[]; segment: number; moved: boolean }
  | { kind: 'marquee'; start: Point; end: Point; base: Set<string> }
  | { kind: 'wire'; from: PinRef; start: Point; at: Point; moved: boolean };

export interface CanvasEvents {
  /** The document changed (`selection` is false) or only the selection / tool did. */
  change: () => void;
  select: () => void;
  notify: (message: string) => void;
}

export class CanvasEditor {
  doc!: DiagramContent;
  selection = new Set<string>();
  tool: Tool = 'select';
  grid = true;

  private view = { x: 0, y: 0, scale: 1 };
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private committed = '';
  private gesture: Gesture | null = null;
  private spaceDown = false;
  private lastTap = { time: 0, key: '' };
  private editing: (() => void) | null = null;
  private frame = 0;
  private readonly svg: SVGSVGElement;

  constructor(
    private readonly host: HTMLElement,
    private readonly events: CanvasEvents,
  ) {
    this.svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.svg.setAttribute('font-family', FONT);
    this.svg.setAttribute('role', 'application');
    this.svg.setAttribute('aria-label', 'Wiring diagram canvas');
    host.append(this.svg);
    this.svg.addEventListener('pointerdown', (e) => this.onDown(e));
    this.svg.addEventListener('pointermove', (e) => this.onMove(e));
    this.svg.addEventListener('pointerup', (e) => this.onUp(e));
    this.svg.addEventListener('pointercancel', () => this.cancel());
    this.svg.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.svg.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', (e) => this.onKey(e));
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') this.setSpace(false);
    });
    window.addEventListener('blur', () => this.setSpace(false));
    new ResizeObserver(() => this.render()).observe(host);
  }

  // ---- document and history -------------------------------------------------

  load(doc: DiagramContent): void {
    this.finishEditing();
    this.doc = doc;
    this.gesture = null;
    this.selection.clear();
    for (const w of doc.canvas_json.wires) {
      const pts = wirePoints(doc.canvas_json, w);
      if (w.pathPoints.length) w.pathPoints = normalize(pts).slice(1, -1);
      else if (pts[0].x !== pts[1].x && pts[0].y !== pts[1].y) this.route(w);
    }
    this.undoStack = [];
    this.redoStack = [];
    this.committed = this.snapshot();
    this.fit();
    this.events.change();
  }

  snapshot(): string {
    const { title, subtitle, notes, canvas_json } = this.doc;
    return JSON.stringify({ title, subtitle, notes, canvas_json });
  }

  /** Applies an edit as one undo step. */
  mutate(edit: () => void): void {
    edit();
    this.commit();
  }

  private commit(): void {
    const now = this.snapshot();
    if (now !== this.committed) {
      this.undoStack.push(this.committed);
      if (this.undoStack.length > HISTORY) this.undoStack.shift();
      this.redoStack = [];
      this.committed = now;
      this.events.change();
    }
    this.render();
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }
  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }
  undo(): void {
    this.timeTravel(this.undoStack, this.redoStack);
  }
  redo(): void {
    this.timeTravel(this.redoStack, this.undoStack);
  }
  private timeTravel(from: string[], to: string[]): void {
    this.cancel();
    const state = from.pop();
    if (!state) return;
    to.push(this.committed);
    this.committed = state;
    this.doc = JSON.parse(state);
    const ids = new Set([...this.canvas.components, ...this.canvas.wires, ...this.canvas.labels].map((x) => x.id));
    this.selection = new Set([...this.selection].filter((id) => ids.has(id)));
    this.render();
    this.events.change();
  }

  private get canvas() {
    return this.doc.canvas_json;
  }

  // ---- editing operations -----------------------------------------------------

  addComponent(type: ComponentType, center: Point): void {
    const { w, h } = LIBRARY[type].size;
    const c = createComponent(type, { x: snap(center.x - w / 2), y: snap(center.y - h / 2) });
    if (type === 'light_fixture') {
      c.name = `Light #${this.canvas.components.filter((o) => o.type === type).length + 1}`;
    }
    this.setTool('select');
    this.mutate(() => {
      this.canvas.components.push(c);
      this.refreshRoutes(new Set([c.id]));
      this.selection = new Set([c.id]);
    });
    this.events.select();
  }

  addWire(from: PinRef, to: PinRef): boolean {
    const error = connectError(this.canvas, from, to);
    if (error) {
      this.events.notify(error);
      return false;
    }
    const wireType = inferWireType(this.canvas, from, to);
    const wire = this.makeWire(from, to, wireType);
    this.route(wire);
    this.canvas.wires.push(wire);
    this.selection = new Set([wire.id]);
    this.commit();
    this.events.select();
    return true;
  }

  private makeWire(from: PinRef, to: PinRef, wireType: WireRole, pathPoints: Point[] = []): Wire {
    return {
      id: uid('wire'),
      fromComponentId: from.componentId,
      fromTerminalId: from.terminalId,
      toComponentId: to.componentId,
      toTerminalId: to.terminalId,
      wireType,
      colorHex: WIRE_STYLE[wireType].color,
      pathPoints,
      routing: 'auto',
      label: '',
    };
  }

  setWireType(w: Wire, type: WireRole): void {
    w.wireType = type;
    w.colorHex = WIRE_STYLE[type].color;
  }

  /** Cuts a wire at a point and splices the halves; returns the new splice's pin. */
  private splitWire(wire: Wire, near: Point): PinRef {
    const pts = wirePoints(this.canvas, wire);
    const { point, segment } = nearestOnPath(pts, near);
    const [a, b] = [pts[segment], pts[segment + 1]];
    // Stay on the wire: snap only along its direction, and off its ends.
    const along = (v: number, s: number, t: number) => {
      const [lo, hi] = [Math.min(s, t), Math.max(s, t)];
      const inset = Math.min(20, (hi - lo) / 2);
      return Math.max(lo + inset, Math.min(hi - inset, snap(v)));
    };
    const at = a.y === b.y ? { x: along(point.x, a.x, b.x), y: a.y } : { x: a.x, y: along(point.y, a.y, b.y) };
    const splice = createComponent('junction', at);
    const pin = { componentId: splice.id, terminalId: 'J' };
    const first = this.makeWire(fromPin(wire), pin, wire.wireType, normalize([...pts.slice(0, segment + 1), at]).slice(1, -1));
    const second = this.makeWire(pin, toPin(wire), wire.wireType, normalize([at, ...pts.slice(segment + 1)]).slice(1, -1));
    first.label = wire.label;
    first.routing = second.routing = wire.routing;
    this.canvas.components.push(splice);
    this.canvas.wires.splice(this.canvas.wires.indexOf(wire), 1, first, second);
    return pin;
  }

  private placeSplice(at: Point): void {
    const wire = this.wireNear(at);
    let id: string;
    if (wire) {
      id = this.splitWire(wire, at).componentId;
    } else {
      const c = createComponent('junction', { x: snap(at.x), y: snap(at.y) });
      this.canvas.components.push(c);
      id = c.id;
    }
    this.selection = new Set([id]);
    this.commit();
    this.events.select();
  }

  deleteSelection(): void {
    const ids = this.selection;
    if (!ids.size) return;
    this.mutate(() => {
      // Removing an in-line splice rejoins its two conductors.
      for (const c of this.canvas.components) {
        if (c.type !== 'junction' || !ids.has(c.id)) continue;
        const pin = { componentId: c.id, terminalId: 'J' };
        const [a, b, more] = wiresAt(this.canvas, pin).filter((w) => !ids.has(w.id));
        if (!a || !b || more || a.wireType !== b.wireType) continue;
        const outward = (w: Wire) => {
          const pts = wirePoints(this.canvas, w);
          return samePin(fromPin(w), pin) ? { pts, far: toPin(w) } : { pts: pts.reverse(), far: fromPin(w) };
        };
        const [p, q] = [outward(a), outward(b)];
        if (samePin(p.far, q.far)) continue;
        const joined = this.makeWire(p.far, q.far, a.wireType, normalize([...p.pts.reverse(), ...q.pts]).slice(1, -1));
        joined.label = a.label || b.label;
        joined.routing = a.routing === 'manual' || b.routing === 'manual' ? 'manual' : 'auto';
        this.canvas.wires = this.canvas.wires.filter((w) => w !== a && w !== b);
        this.canvas.wires.push(joined);
      }
      this.canvas.components = this.canvas.components.filter((c) => !ids.has(c.id));
      this.canvas.labels = this.canvas.labels.filter((l) => !ids.has(l.id));
      this.canvas.wires = this.canvas.wires.filter(
        (w) => !ids.has(w.id) && !ids.has(w.fromComponentId) && !ids.has(w.toComponentId),
      );
      this.selection = new Set();
    });
    this.events.select();
  }

  /** Copies selected components and labels, plus the wires running between them. */
  duplicateSelection(): void {
    const picked = this.canvas.components.filter((c) => this.selection.has(c.id));
    const labels = this.canvas.labels.filter((l) => this.selection.has(l.id));
    if (!picked.length && !labels.length) return;
    const shift = (p: Point): Point => ({ x: p.x + 40, y: p.y + 40 });
    this.mutate(() => {
      const ids = new Map(picked.map((c) => [c.id, uid(c.type)]));
      const wires = this.canvas.wires.filter((w) => ids.has(w.fromComponentId) && ids.has(w.toComponentId));
      const newLabels = labels.map((l) => ({ ...l, id: uid('label'), position: shift(l.position) }));
      this.canvas.components.push(
        ...picked.map((c) => ({ ...structuredClone(c), id: ids.get(c.id)!, position: shift(c.position) })),
      );
      this.canvas.wires.push(
        ...wires.map((w) => ({
          ...structuredClone(w),
          id: uid('wire'),
          fromComponentId: ids.get(w.fromComponentId)!,
          toComponentId: ids.get(w.toComponentId)!,
          pathPoints: w.pathPoints.map(shift),
        })),
      );
      this.canvas.labels.push(...newLabels);
      this.selection = new Set([...ids.values(), ...newLabels.map((l) => l.id)]);
    });
    this.events.select();
  }

  select(ids: string[]): void {
    this.selection = new Set(ids);
    this.render();
    this.events.select();
  }

  // ---- wire routing -------------------------------------------------------------

  private routeEnd(pin: PinRef): RouteEnd {
    const hit = findPin(this.canvas, pin)!;
    return {
      point: pinPoint(this.canvas, pin),
      direction: hit.terminal.direction,
      rect: hit.component.type === 'junction' ? undefined : bodyRect(hit.component),
    };
  }

  private computeRoute(from: PinRef, to: PinRef | Point, self: Wire | null, coarse: boolean): Point[] {
    const target = 'componentId' in to ? to : null;
    const obstacles = this.canvas.components
      .filter((c) => c.type !== 'junction' || (c.id !== from.componentId && c.id !== target?.componentId))
      .map(bodyRect);
    if (!coarse) {
      // Keep wires off captions too. The relay's name sits inside its body.
      for (const c of this.canvas.components) {
        const name = c.type === 'aqara_t2' ? null : nameRect(c);
        if (name) obstacles.push(name);
      }
      obstacles.push(...this.canvas.labels.map(labelRect));
    }
    const others = coarse ? [] : this.canvas.wires.filter((w) => w !== self).map((w) => wirePoints(this.canvas, w));
    const end = target ? this.routeEnd(target) : { point: to as Point };
    return autoRoute(this.routeEnd(from), end, obstacles, others, coarse);
  }

  route(w: Wire, coarse = false): void {
    w.pathPoints = [];
    w.pathPoints = this.computeRoute(fromPin(w), toPin(w), w, coarse);
  }

  /** Re-routes automatic wires attached to, or now running through, changed components. */
  refreshRoutes(changed: Set<string>, attachedToo = true): void {
    const bodies = this.canvas.components.filter((c) => changed.has(c.id) && c.type !== 'junction').map(bodyRect);
    for (const w of this.canvas.wires) {
      if (w.routing === 'manual') continue;
      const attached = changed.has(w.fromComponentId) || changed.has(w.toComponentId);
      if (attached ? attachedToo : bodies.some((r) => pathHitsRect(wirePoints(this.canvas, w), r))) this.route(w);
    }
  }

  /** Positions dragged items at an offset from where the gesture (or key press) began. */
  private applyMove(origin: DiagramContent['canvas_json'], ids: Set<string>, dx: number, dy: number, coarse: boolean): void {
    const shift = (p: Point): Point => ({ x: p.x + dx, y: p.y + dy });
    for (const list of [
      [this.canvas.components, origin.components],
      [this.canvas.labels, origin.labels],
    ] as [(ElectricalComponent | TextLabel)[], (ElectricalComponent | TextLabel)[]][]) {
      list[0].forEach((item, i) => {
        if (ids.has(item.id)) item.position = shift(list[1][i].position);
      });
    }
    this.canvas.wires.forEach((w, i) => {
      const was = origin.wires[i];
      const [a, b] = [ids.has(w.fromComponentId), ids.has(w.toComponentId)];
      if (a && b) {
        w.pathPoints = was.pathPoints.map(shift);
      } else if ((a || b) && w.routing === 'auto') {
        this.route(w, coarse);
      } else if (a || b) {
        const pts = wirePoints(origin, was);
        const moved = a ? moveStart(pts, dx, dy) : moveStart(pts.reverse(), dx, dy).reverse();
        w.pathPoints = moved.slice(1, -1);
      }
    });
    if (!coarse) this.refreshRoutes(ids, false);
  }

  // ---- view ---------------------------------------------------------------------

  private get size() {
    return { w: this.host.clientWidth || 1, h: this.host.clientHeight || 1 };
  }

  /** The part of the drawing currently visible, in diagram units. */
  get viewBox(): Rect {
    const { w, h } = this.size;
    return { x: this.view.x, y: this.view.y, w: w / this.view.scale, h: h / this.view.scale };
  }

  get zoom(): number {
    return this.view.scale;
  }

  sheet(): Rect {
    return layout(this.doc).sheet;
  }

  fit(): void {
    const { w, h } = this.size;
    const s = this.sheet();
    const scale = Math.max(0.1, Math.min(w / (s.w + 40), h / (s.h + 40), 2));
    this.view = { scale, x: s.x + s.w / 2 - w / scale / 2, y: s.y + s.h / 2 - h / scale / 2 };
    this.render();
    this.events.select();
  }

  zoomBy(factor: number, about?: Point): void {
    const { w, h } = this.size;
    const p = about ?? { x: this.view.x + w / this.view.scale / 2, y: this.view.y + h / this.view.scale / 2 };
    const scale = Math.max(0.1, Math.min(6, this.view.scale * factor));
    const k = this.view.scale / scale;
    this.view = { scale, x: p.x - (p.x - this.view.x) * k, y: p.y - (p.y - this.view.y) * k };
    this.render();
    this.events.select();
  }

  toDiagram(clientX: number, clientY: number): Point {
    const r = this.host.getBoundingClientRect();
    return { x: this.view.x + (clientX - r.left) / this.view.scale, y: this.view.y + (clientY - r.top) / this.view.scale };
  }

  contains(clientX: number, clientY: number): boolean {
    const r = this.host.getBoundingClientRect();
    return clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom;
  }

  setTool(tool: Tool): void {
    this.cancel();
    this.tool = tool;
    this.updateCursor();
    this.events.select();
  }

  private setSpace(down: boolean): void {
    this.spaceDown = down;
    this.updateCursor();
  }

  private updateCursor(): void {
    this.svg.dataset.cursor = this.spaceDown || this.gesture?.kind === 'pan' ? 'pan' : this.tool;
  }

  render(): void {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.draw());
  }

  private draw(): void {
    if (!this.doc) return;
    const v = this.viewBox;
    const g = this.gesture;
    const s = this.sheet();
    let extra = '';
    let target: PinRef | null = null;
    if (g?.kind === 'wire') {
      target = this.snapPin(g.at, g.from);
      const role = target ? inferWireType(this.canvas, g.from, target) : (findPin(this.canvas, g.from)!.component.type === 'junction' && wiresAt(this.canvas, g.from)[0]?.wireType) || findPin(this.canvas, g.from)!.terminal.role;
      const end = target ? pinPoint(this.canvas, target) : g.at;
      const start = pinPoint(this.canvas, g.from);
      if (Math.hypot(end.x - start.x, end.y - start.y) > 4) {
        extra = draftWire([start, ...this.computeRoute(g.from, target ?? g.at, null, true), end], role);
      }
    } else if (g?.kind === 'marquee') {
      const r = rectOf(g.start, g.end);
      extra = `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" fill="#2563EB" fill-opacity="0.08" stroke="#2563EB" stroke-width="${1 / this.view.scale}"/>`;
    }
    const drawing = g?.kind === 'wire' ? g : null;
    const pinClass = (pin: PinRef): string => {
      if (!drawing) return '';
      if (samePin(pin, drawing.from)) return 'source';
      if (connectError(this.canvas, drawing.from, pin)) return 'blocked';
      return `${isSuspicious(this.canvas, drawing.from, pin) ? 'caution' : 'valid'}${target && samePin(pin, target) ? ' target' : ''}`;
    };
    this.svg.setAttribute('viewBox', `${v.x} ${v.y} ${v.w} ${v.h}`);
    const line = 1 / this.view.scale;
    const step = this.view.scale < 0.45 ? 100 : 20;
    this.svg.innerHTML =
      `<defs><pattern id="grid" width="${step}" height="${step}" patternUnits="userSpaceOnUse"><path d="M${step} 0H0V${step}" fill="none" stroke="#E5EAF0" stroke-width="${line}"/></pattern></defs>` +
      `<rect x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}" fill="#fff" stroke="#CBD5E1" stroke-width="${line}"/>` +
      (this.grid ? `<rect x="${v.x}" y="${v.y}" width="${v.w}" height="${v.h}" fill="url(#grid)"/>` : '') +
      renderScene(this.doc, { selection: this.selection, pinClass, extra });
  }

  // ---- pointer input ------------------------------------------------------------

  private snapPin(at: Point, from: PinRef): PinRef | null {
    let best: PinRef | null = null;
    let distance = Math.max(12, SNAP_PX / this.view.scale);
    for (const c of this.canvas.components) {
      for (const t of c.terminals) {
        const pin = { componentId: c.id, terminalId: t.id };
        const p = pinPoint(this.canvas, pin);
        const d = Math.hypot(p.x - at.x, p.y - at.y);
        if (d < distance && !connectError(this.canvas, from, pin)) {
          best = pin;
          distance = d;
        }
      }
    }
    return best;
  }

  private wireNear(at: Point): Wire | null {
    let best: Wire | null = null;
    let distance = Math.max(8, 10 / this.view.scale);
    for (const w of this.canvas.wires) {
      const d = nearestOnPath(wirePoints(this.canvas, w), at).distance;
      if (d < distance) {
        best = w;
        distance = d;
      }
    }
    return best;
  }

  private onDown(e: PointerEvent): void {
    // Commit any focused field first: its edit would be lost if the inspector is rebuilt.
    (document.activeElement as HTMLElement | null)?.blur?.();
    this.finishEditing();
    if (e.button === 2) return;
    const at = this.toDiagram(e.clientX, e.clientY);
    const el = (e.target as Element).closest<SVGElement>('[data-kind]');
    const kind = el?.dataset.kind ?? '';
    const id = el?.dataset.id ?? '';
    this.svg.setPointerCapture(e.pointerId);

    if (e.button === 1 || this.spaceDown) {
      this.gesture = { kind: 'pan', start: { x: e.clientX, y: e.clientY }, view: { ...this.view }, moved: false, clear: false };
      this.updateCursor();
      return;
    }
    if (this.gesture?.kind === 'wire') {
      this.finishWire(this.gesture, at); // second click of click-click wiring
      return;
    }
    if (this.tool === 'splice') {
      this.placeSplice(at);
      return;
    }
    if (this.tool === 'text') {
      const label = { id: uid('label'), text: 'Text', position: { x: snap(at.x), y: snap(at.y) } };
      this.setTool('select');
      this.canvas.labels.push(label);
      this.selection = new Set([label.id]);
      this.commit();
      this.events.select();
      this.svg.releasePointerCapture(e.pointerId);
      this.draw();
      e.preventDefault(); // keep focus in the text box about to open
      this.editText('label', label.id);
      return;
    }

    const key = `${kind}:${id}`;
    const double = key !== ':' && this.lastTap.key === key && e.timeStamp - this.lastTap.time < 400;
    this.lastTap = { key, time: double ? 0 : e.timeStamp };
    if (double && kind !== 'component' && kind !== 'pin') {
      this.svg.releasePointerCapture(e.pointerId);
      this.gesture = null;
      e.preventDefault();
      this.editText(kind, id);
      return;
    }

    const junction = kind === 'pin' && this.canvas.components.find((c) => c.id === id)?.type === 'junction';
    if (kind === 'pin' && !e.shiftKey && !(junction && this.selection.has(id))) {
      const from = { componentId: id, terminalId: el!.dataset.terminal! };
      const full = pinFullError(this.canvas, from);
      if (full) this.events.notify(full);
      else this.gesture = { kind: 'wire', from, start: at, at, moved: false };
      this.render();
      return;
    }
    if (['component', 'name', 'label', 'wire'].includes(kind) || junction) {
      if (e.shiftKey) {
        if (!this.selection.delete(id)) this.selection.add(id);
      } else if (!this.selection.has(id)) {
        this.selection = new Set([id]);
      }
      this.events.select();
      const wire = this.canvas.wires.find((w) => w.id === id);
      if (wire && !e.shiftKey) {
        const points = wirePoints(this.canvas, wire);
        this.gesture = { kind: 'segment', start: at, wire, points, segment: nearestOnPath(points, at).segment, moved: false };
      } else if (!wire && this.selection.has(id)) {
        this.gesture = { kind: 'move', start: at, origin: JSON.stringify(this.canvas), ids: new Set(this.selection), moved: false };
      }
      this.render();
      return;
    }
    this.gesture = e.shiftKey
      ? { kind: 'marquee', start: at, end: at, base: new Set(this.selection) }
      : { kind: 'pan', start: { x: e.clientX, y: e.clientY }, view: { ...this.view }, moved: false, clear: true };
    this.updateCursor();
  }

  private onMove(e: PointerEvent): void {
    const g = this.gesture;
    if (!g) return;
    const at = this.toDiagram(e.clientX, e.clientY);
    if (g.kind === 'pan') {
      const [dx, dy] = [e.clientX - g.start.x, e.clientY - g.start.y];
      g.moved ||= Math.hypot(dx, dy) > 3;
      if (g.moved) {
        this.view.x = g.view.x - dx / this.view.scale;
        this.view.y = g.view.y - dy / this.view.scale;
      }
    } else if (g.kind === 'marquee') {
      g.end = at;
      const r = rectOf(g.start, g.end);
      const inside = (b: Rect) => b.x < r.x + r.w && b.x + b.w > r.x && b.y < r.y + r.h && b.y + b.h > r.y;
      this.selection = new Set([
        ...g.base,
        ...this.canvas.components.filter((c) => inside(bodyRect(c))).map((c) => c.id),
        ...this.canvas.labels.filter((l) => inside({ ...l.position, w: 1, h: 1 })).map((l) => l.id),
      ]);
    } else {
      g.moved ||= Math.hypot(at.x - g.start.x, at.y - g.start.y) * this.view.scale > 4;
      if (g.kind === 'wire') {
        g.at = at;
      } else if (g.moved && g.kind === 'move') {
        this.applyMove(JSON.parse(g.origin), g.ids, snap(at.x - g.start.x), snap(at.y - g.start.y), true);
      } else if (g.moved && g.kind === 'segment') {
        g.wire.routing = 'manual';
        g.wire.pathPoints = moveSegment(g.points, g.segment, { x: snap(at.x), y: snap(at.y) }).slice(1, -1);
      }
    }
    this.render();
  }

  private onUp(e: PointerEvent): void {
    const g = this.gesture;
    if (!g) return;
    const at = this.toDiagram(e.clientX, e.clientY);
    if (g.kind === 'wire') {
      if (g.moved) {
        this.finishWire(g, at);
      } else if (findPin(this.canvas, g.from)?.component.type === 'junction') {
        // A plain click on a splice selects it (it can then be dragged).
        this.gesture = null;
        this.select([g.from.componentId]);
      }
      return; // a plain click on a terminal keeps wiring until the next click
    }
    this.gesture = null;
    this.updateCursor();
    if (g.kind === 'pan') {
      if (g.clear && !g.moved && this.selection.size) this.select([]);
    } else if (g.kind === 'marquee') {
      this.events.select();
    } else if (g.moved) {
      if (g.kind === 'move') {
        this.applyMove(JSON.parse(g.origin), g.ids, snap(at.x - g.start.x), snap(at.y - g.start.y), false);
      }
      this.commit();
    }
    this.render();
  }

  private finishWire(g: { from: PinRef }, at: Point): void {
    this.gesture = null;
    const target = this.snapPin(at, g.from);
    if (target) {
      this.addWire(g.from, target);
      return;
    }
    // Say why when the drop was on a terminal that cannot take this wire.
    for (const c of this.canvas.components) {
      for (const t of c.terminals) {
        const pin = { componentId: c.id, terminalId: t.id };
        const p = pinPoint(this.canvas, pin);
        if (Math.hypot(p.x - at.x, p.y - at.y) > 12) continue;
        if (!samePin(pin, g.from)) this.events.notify(connectError(this.canvas, g.from, pin) ?? '');
        this.render();
        return;
      }
    }
    const wire = this.wireNear(at);
    // Dropping on another conductor taps into it with a splice.
    if (wire && !samePin(fromPin(wire), g.from) && !samePin(toPin(wire), g.from)) {
      this.addWire(g.from, this.splitWire(wire, at));
      return;
    }
    this.render();
  }

  /** Abandons the gesture in progress, restoring anything it moved. */
  private cancel(): void {
    const g = this.gesture;
    this.gesture = null;
    if ((g?.kind === 'move' || g?.kind === 'segment') && g.moved) {
      this.doc = JSON.parse(this.committed);
      this.events.select(); // the inspector must not keep editing the discarded copy
    }
    if (this.doc) this.render();
    this.updateCursor();
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    this.finishEditing();
    const unit = e.deltaMode === 1 ? 20 : 1;
    this.zoomBy(Math.exp(-Math.max(-150, Math.min(150, e.deltaY * unit)) * (e.ctrlKey ? 0.008 : 0.0016)), this.toDiagram(e.clientX, e.clientY));
  }

  // ---- keyboard -------------------------------------------------------------------

  private onKey(e: KeyboardEvent): void {
    const el = e.target as HTMLElement;
    if (!this.doc || el.closest?.('input, textarea, select, dialog')) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (mod) {
      if (k === 'z') e.shiftKey ? this.redo() : this.undo();
      else if (k === 'y') this.redo();
      else if (k === 'd') this.duplicateSelection();
      else if (k === 'a') {
        this.select([...this.canvas.components, ...this.canvas.wires, ...this.canvas.labels].map((x) => x.id));
      } else return;
      e.preventDefault();
      return;
    }
    if (e.altKey) return;
    const arrows: Record<string, Point> = {
      arrowleft: { x: -GRID, y: 0 },
      arrowright: { x: GRID, y: 0 },
      arrowup: { x: 0, y: -GRID },
      arrowdown: { x: 0, y: GRID },
    };
    if (arrows[k] && this.selection.size && !this.gesture) {
      const n = e.shiftKey ? 5 : 1;
      this.mutate(() => this.applyMove(structuredClone(this.canvas), this.selection, arrows[k].x * n, arrows[k].y * n, false));
    } else if (k === 'delete' || k === 'backspace') {
      this.cancel();
      this.deleteSelection();
    } else if (k === 'escape') {
      if (this.gesture) this.cancel();
      else if (this.tool !== 'select') this.setTool('select');
      else this.select([]);
    } else if (e.code === 'Space' && !el.closest?.('button')) this.setSpace(true);
    else if (k === 'v') this.setTool('select');
    else if (k === 'j') this.setTool('splice');
    else if (k === 't') this.setTool('text');
    else if (k === 'f') this.fit();
    else if (k === 'g') {
      this.grid = !this.grid;
      this.render();
      this.events.select();
    } else return;
    e.preventDefault();
  }

  // ---- in-place text editing --------------------------------------------------------

  private finishEditing(): void {
    this.editing?.();
  }

  /** Opens a text box over any drawn text: header, notes, legend, names and labels. */
  private editText(kind: string, id: string): void {
    const doc = this.doc;
    const { components, wires, labels, legend } = doc.canvas_json;
    const component = components.find((c) => c.id === id);
    const wire = wires.find((w) => w.id === id);
    const label = labels.find((l) => l.id === id);
    let field: { value: string; set: (v: string) => void; multi: boolean } | null = null;
    if (kind === 'title') field = { value: doc.title, set: (v) => (doc.title = v.trim() || doc.title), multi: false };
    else if (kind === 'subtitle') field = { value: doc.subtitle, set: (v) => (doc.subtitle = v.trim()), multi: false };
    else if (kind === 'notes') field = { value: doc.notes, set: (v) => (doc.notes = v.trim()), multi: true };
    else if (kind === 'legend') {
      const role = id as WireRole;
      field = {
        value: legend.text[role] ?? WIRE_STYLE[role].legend,
        set: (v) => {
          if (v.trim() && v.trim() !== WIRE_STYLE[role].legend) legend.text[role] = v.trim();
          else delete legend.text[role];
        },
        multi: false,
      };
    } else if (kind === 'name' && component) field = { value: component.name, set: (v) => (component.name = v.trim()), multi: true };
    else if (kind === 'wire' && wire) field = { value: wire.label, set: (v) => (wire.label = v.trim()), multi: true };
    else if (kind === 'label' && label) {
      field = {
        value: label.text,
        set: (v) => {
          if (v.trim()) label.text = v.trim();
          else doc.canvas_json.labels = labels.filter((l) => l !== label);
        },
        multi: true,
      };
    }
    if (!field) return;
    this.finishEditing();
    const { set, multi, value } = field;

    const target = this.svg.querySelector(`[data-kind="${kind}"][data-id="${CSS.escape(id)}"]`)?.getBoundingClientRect();
    const frame = this.host.getBoundingClientRect();
    const box = document.createElement(multi ? 'textarea' : 'input');
    box.className = 'inline-editor';
    box.value = value;
    box.setAttribute('aria-label', `Edit ${kind}`);
    const lines = Math.max(2, value.split('\n').length + 1);
    if (box instanceof HTMLTextAreaElement) box.rows = lines;
    const width = Math.min(frame.width - 24, Math.max(200, kind === 'wire' ? 0 : (target?.width ?? 0) + 40));
    const cx = target ? target.left + target.width / 2 - frame.left : frame.width / 2;
    const cy = target ? target.top + target.height / 2 - frame.top : frame.height / 2;
    const height = multi ? lines * 20 + 12 : 34;
    box.style.width = `${width}px`;
    box.style.left = `${Math.max(12, Math.min(frame.width - width - 12, cx - width / 2))}px`;
    box.style.top = `${Math.max(12, Math.min(frame.height - height - 12, cy - height / 2))}px`;
    const close = (save: boolean) => {
      if (!this.editing) return;
      this.editing = null;
      const text = box.value;
      box.remove();
      if (save && text !== value) this.mutate(() => set(text));
    };
    this.editing = () => close(true);
    box.addEventListener('blur', () => close(true));
    box.addEventListener('keydown', ((e: KeyboardEvent) => {
      if (e.key === 'Escape') close(false);
      else if (e.key === 'Enter' && (!multi || e.ctrlKey || e.metaKey)) close(true);
      else return;
      e.preventDefault();
      e.stopPropagation();
    }) as EventListener);
    this.host.append(box);
    box.focus();
    box.select();
  }
}

function rectOf(a: Point, b: Point): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}
