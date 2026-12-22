// Pure helpers over the canvas document: lookups, normalisation and wiring rules.
import { LIBRARY, WIRE_STYLE, WIRE_ROLES, terminalPoint, terminalsFor, uid } from './svg-library.ts';
import type { CanvasData, ComponentType, ElectricalComponent, Point, Terminal, Wire, WireRole } from './types.ts';

export interface PinRef {
  componentId: string;
  terminalId: string;
}

export const emptyCanvas = (): CanvasData => ({
  version: 1,
  components: [],
  wires: [],
  labels: [],
  legend: { visible: true, text: {} },
});

const num = (v: unknown, fallback = 0): number => (Number.isFinite(Number(v)) ? Number(v) : fallback);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const list = (v: unknown): any[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const point = (v: any): Point => ({ x: num(v?.x), y: num(v?.y) });

/** Accepts anything the API may hold and returns a document that is safe to edit and render. */
export function normalizeCanvas(raw: unknown): CanvasData {
  const src = (raw && typeof raw === 'object' ? raw : {}) as any;
  const canvas = emptyCanvas();
  for (const c of list(src.components)) {
    if (!Object.hasOwn(LIBRARY, c.type)) continue;
    const type = c.type as ComponentType;
    canvas.components.push({
      id: str(c.id) || uid(type),
      type,
      name: str(c.name),
      position: point(c.position),
      properties: { ...LIBRARY[type].defaults, ...(c.properties && typeof c.properties === 'object' ? c.properties : {}) },
      // Offsets always come from the library so saved diagrams follow artwork changes.
      terminals: terminalsFor(type),
    });
  }
  for (const w of list(src.wires)) {
    const wireType: WireRole = WIRE_ROLES.includes(w.wireType) ? w.wireType : 'hot_line';
    const wire: Wire = {
      id: str(w.id) || uid('wire'),
      fromComponentId: str(w.fromComponentId),
      fromTerminalId: str(w.fromTerminalId),
      toComponentId: str(w.toComponentId),
      toTerminalId: str(w.toTerminalId),
      wireType,
      colorHex: WIRE_STYLE[wireType].color,
      pathPoints: list(w.pathPoints).map(point),
      routing: w.routing === 'manual' ? 'manual' : 'auto',
      label: str(w.label),
    };
    if (findPin(canvas, fromPin(wire)) && findPin(canvas, toPin(wire))) canvas.wires.push(wire);
  }
  for (const l of list(src.labels)) {
    canvas.labels.push({ id: str(l.id) || uid('label'), text: str(l.text), position: point(l.position) });
  }
  canvas.legend.visible = src.legend?.visible !== false;
  for (const role of WIRE_ROLES) {
    const text = src.legend?.text?.[role];
    if (typeof text === 'string') canvas.legend.text[role] = text;
  }
  return canvas;
}

export const fromPin = (w: Wire): PinRef => ({ componentId: w.fromComponentId, terminalId: w.fromTerminalId });
export const toPin = (w: Wire): PinRef => ({ componentId: w.toComponentId, terminalId: w.toTerminalId });
export const samePin = (a: PinRef, b: PinRef): boolean =>
  a.componentId === b.componentId && a.terminalId === b.terminalId;

export function findPin(canvas: CanvasData, pin: PinRef): { component: ElectricalComponent; terminal: Terminal } | null {
  const component = canvas.components.find((c) => c.id === pin.componentId);
  const terminal = component?.terminals.find((t) => t.id === pin.terminalId);
  return component && terminal ? { component, terminal } : null;
}

export function pinPoint(canvas: CanvasData, pin: PinRef): Point {
  const hit = findPin(canvas, pin);
  return hit ? terminalPoint(hit.component, hit.terminal) : { x: 0, y: 0 };
}

export const wirePoints = (canvas: CanvasData, w: Wire): Point[] => [
  pinPoint(canvas, fromPin(w)),
  ...w.pathPoints,
  pinPoint(canvas, toPin(w)),
];

export const wiresAt = (canvas: CanvasData, pin: PinRef): Wire[] =>
  canvas.wires.filter((w) => samePin(fromPin(w), pin) || samePin(toPin(w), pin));

export const displayName = (c: ElectricalComponent): string =>
  c.name.replace(/\s*\n\s*/g, ' ').trim() || LIBRARY[c.type].title;

/** Role a pin plays for wiring: a splice takes on the role of whatever is already spliced there. */
export function pinRole(canvas: CanvasData, pin: PinRef): WireRole | undefined {
  const hit = findPin(canvas, pin);
  if (hit?.component.type === 'junction') return wiresAt(canvas, pin)[0]?.wireType;
  return hit?.terminal.role;
}

export function inferWireType(canvas: CanvasData, a: PinRef, b: PinRef): WireRole {
  const roles = [pinRole(canvas, a), pinRole(canvas, b)];
  if (roles.every((r) => r === 'jumper')) return 'jumper';
  for (const r of ['ground', 'neutral', 'low_voltage_control', 'switched_load'] as const) {
    if (roles.includes(r)) return r;
  }
  return 'hot_line';
}

/** Reason a wire cannot be drawn between two pins, or null when it can. */
export function connectError(canvas: CanvasData, a: PinRef, b: PinRef): string | null {
  if (samePin(a, b)) return 'A wire needs two different terminals.';
  if (wiresAt(canvas, a).some((w) => samePin(fromPin(w), b) || samePin(toPin(w), b))) {
    return 'These terminals are already connected.';
  }
  return pinFullError(canvas, a) ?? pinFullError(canvas, b);
}

export function pinFullError(canvas: CanvasData, pin: PinRef): string | null {
  const hit = findPin(canvas, pin);
  if (!hit) return 'Unknown terminal.';
  const { component, terminal } = hit;
  if (wiresAt(canvas, pin).length < terminal.connectionLimit) return null;
  const n = terminal.connectionLimit;
  return `${displayName(component)} ${terminal.label} accepts ${n} conductor${n > 1 ? 's' : ''}. Splice with a wire nut instead.`;
}

/** Allowed but electrically suspicious pairings, tinted amber while wiring. */
export function isSuspicious(canvas: CanvasData, a: PinRef, b: PinRef): boolean {
  const family = (r: WireRole | undefined) =>
    r === 'switched_load' || r === 'jumper' ? 'hot_line' : r;
  const [ra, rb] = [family(pinRole(canvas, a)), family(pinRole(canvas, b))];
  if (!ra || !rb || ra === rb) return false;
  // A wall switch between COM and S1/S2 is the normal way to wire a relay input.
  const control = [a, b].find((p) => pinRole(canvas, p) === 'low_voltage_control');
  if (control) {
    const other = control === a ? b : a;
    return findPin(canvas, other)?.component.type !== 'switch_single' || rb === 'ground' || ra === 'ground';
  }
  return true;
}
