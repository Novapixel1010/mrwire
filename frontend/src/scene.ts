// Renders a diagram to SVG markup. The editor and the exporters share this code,
// so what is exported is what is on screen.
import { FONT, LIBRARY, WIRE_ROLES, WIRE_STYLE, bodyRect, esc, terminalPoint } from './svg-library.ts';
import { findHops, pathData } from './routing.ts';
import { wirePoints, wiresAt } from './model.ts';
import type { PinRef } from './model.ts';
import type { CanvasData, DiagramContent, ElectricalComponent, Point, Rect, TextLabel, Wire, WireRole } from './types.ts';

export interface EditorOverlay {
  selection: Set<string>;
  /** Class for a pin while a wire is being drawn. */
  pinClass: (pin: PinRef) => string;
  /** Extra markup drawn on top (draft wire, marquee). */
  extra: string;
}

const HALO = 'stroke="#fff" stroke-width="4" stroke-linejoin="round" paint-order="stroke"';
const INK = '#111827';

const textWidth = (s: string, size: number): number => s.length * size * 0.5;

function multiline(text: string, x: number, y: number, size: number, anchor: 'start' | 'middle', attrs = '', boldAll = false): string {
  const lines = text.split('\n');
  return (
    `<text font-size="${size}" fill="${INK}" text-anchor="${anchor}" ${attrs}>` +
    lines
      .map((l, i) => `<tspan x="${x}" y="${y + i * size * 1.25}"${i === 0 || boldAll ? ' font-weight="700"' : ''}>${esc(l) || '&#160;'}</tspan>`)
      .join('') +
    '</text>'
  );
}

export function nameRect(c: ElectricalComponent): Rect | null {
  if (!c.name) return null;
  const { x, y, anchor, size = 15 } = LIBRARY[c.type].name;
  const lines = c.name.split('\n');
  const w = Math.max(...lines.map((l) => textWidth(l, size)));
  return {
    x: c.position.x + x - (anchor === 'middle' ? w / 2 : 0),
    y: c.position.y + y - size,
    w,
    h: lines.length * size * 1.25,
  };
}

export function labelRect(l: TextLabel): Rect {
  const lines = l.text.split('\n');
  const w = Math.max(...lines.map((s) => textWidth(s, 15)));
  return { x: l.position.x - w / 2, y: l.position.y - 15, w, h: lines.length * 19 };
}

function union(rects: Rect[]): Rect | null {
  if (!rects.length) return null;
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  return {
    x,
    y,
    w: Math.max(...rects.map((r) => r.x + r.w)) - x,
    h: Math.max(...rects.map((r) => r.y + r.h)) - y,
  };
}

/** Wire roles in use, in legend order. */
export function usedRoles(canvas: CanvasData): WireRole[] {
  const used = new Set(canvas.wires.map((w) => w.wireType));
  if (canvas.components.some((c) => c.type === 'aqara_t2' && c.properties.jumperBridge)) used.add('jumper');
  return WIRE_ROLES.filter((r) => used.has(r));
}

function wrap(text: string, max: number): string[] {
  return text.split('\n').flatMap((line) => {
    const out = [''];
    for (const word of line.split(' ')) {
      const cur = out[out.length - 1];
      if (cur && cur.length + word.length + 1 > max) out.push(word);
      else out[out.length - 1] = cur ? `${cur} ${word}` : word;
    }
    return out;
  });
}

const LEGEND_COL = 290;
const LEGEND_ROW = 22;

interface Layout {
  sheet: Rect;
  cx: number;
  legend: { roles: WireRole[]; cols: number; rect: Rect } | null;
  notes: string[];
  notesY: number;
}

/** The sheet grows with its content; title sits on top, legend and notes below. */
export function layout(doc: DiagramContent): Layout {
  const canvas = doc.canvas_json;
  const pts = canvas.wires.flatMap((w) => wirePoints(canvas, w));
  const content = union([
    ...canvas.components.flatMap((c) => [bodyRect(c), nameRect(c)].filter((r) => r !== null)),
    ...pts.map((p) => ({ ...p, w: 0, h: 0 })),
    ...canvas.labels.map(labelRect),
  ]);
  const left = Math.min(0, (content?.x ?? 0) - 60);
  const right = Math.max(1400, content ? content.x + content.w + 60 : 0);
  const top = Math.min(0, (content?.y ?? 0) - 120);
  let y = Math.max(660, content ? content.y + content.h + 40 : 0);
  const cx = (left + right) / 2;

  const roles = canvas.legend.visible ? usedRoles(canvas) : [];
  let legend: Layout['legend'] = null;
  if (roles.length) {
    const cols = roles.length > 3 ? 2 : 1;
    const w = cols * LEGEND_COL + 10;
    const h = Math.ceil(roles.length / cols) * LEGEND_ROW + 16;
    legend = { roles, cols, rect: { x: cx - w / 2, y, w, h } };
    y += h;
  }
  const notes = doc.notes ? wrap(doc.notes, 150) : [];
  const notesY = y + 28;
  return {
    sheet: { x: left, y: top, w: right - left, h: notesY + Math.max(1, notes.length) * 20 + 12 - top },
    cx,
    legend,
    notes,
    notesY,
  };
}

function strokes(d: string, role: WireRole, extra = ''): string {
  const { color, outline } = WIRE_STYLE[role];
  const base = `d="${d}" fill="none" stroke-linecap="round" ${extra}`;
  return outline
    ? `<path ${base} stroke="${outline}" stroke-width="5"/><path ${base} stroke="${color}" stroke-width="3"/>`
    : `<path ${base} stroke="${color}" stroke-width="4"/>`;
}

export const draftWire = (points: Point[], role: WireRole): string =>
  `<g opacity="0.75" pointer-events="none">${strokes(pathData(points), role, 'stroke-dasharray="8 6"')}</g>`;

function wireLabel(w: Wire, pts: Point[]): string {
  if (!w.label) return '';
  let best = 0;
  const score = (i: number) => {
    const dx = Math.abs(pts[i + 1].x - pts[i].x);
    return dx || Math.abs(pts[i + 1].y - pts[i].y) / 1000; // verticals only when nothing is horizontal
  };
  for (let i = 1; i + 1 < pts.length; i++) if (score(i) > score(best)) best = i;
  const [p, q] = [pts[best], pts[best + 1]];
  const lines = w.label.split('\n').length;
  const [mx, my] = [(p.x + q.x) / 2, (p.y + q.y) / 2];
  return p.y === q.y
    ? multiline(w.label, mx, my - 10 - (lines - 1) * 17.5, 14, 'middle', HALO)
    : multiline(w.label, mx + 10, my, 14, 'start', HALO);
}

function splice(p: Point, role: WireRole | undefined, style: string | undefined): string {
  const { color, outline } = role ? WIRE_STYLE[role] : { color: '#9CA3AF', outline: undefined };
  if (style === 'wire_nut') {
    const cap = role === 'ground' ? '#16A34A' : role === 'neutral' ? '#FACC15' : role === 'hot_line' ? '#F97316' : color;
    return (
      `<g transform="translate(${p.x} ${p.y})"><path d="M-8 5L-5 -11Q0 -15 5 -11L8 5Q0 9 -8 5Z" fill="${cap}" stroke="${INK}" stroke-width="1.3"/>` +
      `<path d="M-3 -9L-4.5 3M0 -10V4M3 -9L4.5 3" stroke="${INK}" stroke-width="0.8" opacity="0.6"/></g>`
    );
  }
  return `<circle cx="${p.x}" cy="${p.y}" r="6" fill="${color}" stroke="${outline ?? color}" stroke-width="1.4"/>`;
}

function groupBoxes(canvas: CanvasData, below: string[]): string {
  const groups = new Map<string, ElectricalComponent[]>();
  for (const c of canvas.components) {
    const g = c.properties.groupLabel;
    if (typeof g === 'string' && g.trim()) groups.set(g, [...(groups.get(g) ?? []), c]);
  }
  return [...groups]
    .map(([label, members]) => {
      const r = union(members.flatMap((c) => [bodyRect(c), nameRect(c)].filter((x) => x !== null)))!;
      below.push(multiline(label, r.x + r.w / 2, r.y + r.h + 34, 15, 'middle', '', true));
      return `<rect x="${r.x - 12}" y="${r.y - 12}" width="${r.w + 24}" height="${r.h + 24}" rx="8" fill="none" stroke="#6B7280" stroke-width="1.4" stroke-dasharray="3 4"/>`;
    })
    .join('');
}

export function renderScene(doc: DiagramContent, ed?: EditorOverlay): string {
  const canvas = doc.canvas_json;
  const L = layout(doc);
  const tag = (kind: string, id: string) => (ed ? `data-kind="${kind}" data-id="${esc(id)}"` : '');
  const selected = (id: string) => ed?.selection.has(id);
  const placeholder = (kind: string, x: number, y: number, s: string) =>
    ed ? `<text ${tag(kind, kind)} x="${x}" y="${y}" font-size="14" fill="#9CA3AF" text-anchor="middle" font-style="italic">${s}</text>` : '';
  const out: string[] = [];

  // header
  out.push(
    `<text ${tag('title', 'title')} x="${L.cx}" y="${L.sheet.y + 58}" font-size="34" font-weight="700" fill="#1E3A5F" text-anchor="middle">${esc(doc.title)}</text>`,
    doc.subtitle
      ? `<text ${tag('subtitle', 'subtitle')} x="${L.cx}" y="${L.sheet.y + 94}" font-size="23" fill="${INK}" text-anchor="middle">${esc(doc.subtitle)}</text>`
      : placeholder('subtitle', L.cx, L.sheet.y + 90, 'Double-click to add a subtitle'),
  );

  // components
  const groupLabels: string[] = [];
  out.push(groupBoxes(canvas, groupLabels), ...groupLabels);
  for (const c of canvas.components) {
    if (c.type === 'junction') continue;
    const lib = LIBRARY[c.type];
    const { w, h } = lib.size;
    const ring = selected(c.id)
      ? `<rect x="-8" y="-8" width="${w + 16}" height="${h + 16}" rx="8" fill="#2563EB" fill-opacity="0.06" stroke="#2563EB" stroke-width="1.6" stroke-dasharray="6 4"/>`
      : '';
    const s2 = c.terminals.find((t) => t.id === 'S2');
    const nc =
      s2 && !wiresAt(canvas, { componentId: c.id, terminalId: 'S2' }).length
        ? `<text x="${s2.positionOffset.x}" y="256" font-size="11" fill="#6B7280" text-anchor="middle">NC</text>`
        : '';
    out.push(
      `<g ${tag('component', c.id)} transform="translate(${c.position.x} ${c.position.y})">${ring}` +
        `${ed ? `<rect width="${w}" height="${h}" fill="transparent"/>` : ''}${lib.art(c.properties)}${nc}</g>`,
    );
    if (c.name) {
      const n = lib.name;
      out.push(
        `<g ${tag('name', c.id)}>${multiline(c.name, c.position.x + n.x, c.position.y + n.y, n.size ?? 15, n.anchor, '', true)}</g>`,
      );
    }
  }

  // wires
  const paths = canvas.wires.map((w) => wirePoints(canvas, w));
  canvas.wires.forEach((w, i) => {
    const d = pathData(paths[i], findHops(paths[i], paths.filter((_, j) => j !== i)));
    out.push(
      `<g ${tag('wire', w.id)}>` +
        (selected(w.id) ? `<path d="${d}" fill="none" stroke="#60A5FA" stroke-width="12" stroke-opacity="0.45" stroke-linecap="round"/>` : '') +
        strokes(d, w.wireType) +
        (ed ? `<path d="${d}" fill="none" stroke="transparent" stroke-width="14"/>` : '') +
        '</g>',
    );
  });
  canvas.wires.forEach((w, i) => {
    if (w.label) out.push(`<g ${tag('wire', w.id)}>${wireLabel(w, paths[i])}</g>`);
  });

  // splices, and dots wherever several conductors share a terminal
  for (const c of canvas.components) {
    for (const t of c.terminals) {
      const attached = wiresAt(canvas, { componentId: c.id, terminalId: t.id });
      const p = terminalPoint(c, t);
      if (c.type === 'junction') {
        if (selected(c.id)) out.push(`<circle cx="${p.x}" cy="${p.y}" r="13" fill="#2563EB" fill-opacity="0.12" stroke="#2563EB" stroke-width="1.6"/>`);
        out.push(splice(p, attached[0]?.wireType, c.properties.spliceStyle));
        if (c.name) {
          const n = LIBRARY.junction.name;
          out.push(multiline(c.name, p.x + n.x, p.y + n.y, 12, 'middle', HALO));
        }
      } else if (attached.length > 1) {
        out.push(splice(p, attached[0].wireType, 'dot'));
      }
    }
  }

  for (const l of canvas.labels) {
    const { x, y } = l.position;
    out.push(`<g ${tag('label', l.id)}>${multiline(l.text, x, y, 15, 'middle', HALO)}${selected(l.id) ? `<circle cx="${x}" cy="${y - 22}" r="4" fill="#2563EB"/>` : ''}</g>`);
  }

  // footer
  if (L.legend) {
    const { roles, cols, rect } = L.legend;
    const rows = Math.ceil(roles.length / cols);
    out.push(`<rect x="${rect.x}" y="${rect.y}" width="${rect.w}" height="${rect.h}" rx="8" fill="#fff" stroke="#9CA3AF" stroke-width="1.4"/>`);
    roles.forEach((role, i) => {
      const x = rect.x + 16 + Math.floor(i / rows) * LEGEND_COL;
      const y = rect.y + 19 + (i % rows) * LEGEND_ROW;
      out.push(
        strokes(`M${x} ${y}H${x + 44}`, role, 'style="stroke-linecap:butt"'),
        `<text ${tag('legend', role)} x="${x + 56}" y="${y + 5}" font-size="15" fill="${INK}">${esc(canvas.legend.text[role] ?? WIRE_STYLE[role].legend)}</text>`,
      );
    });
  }
  if (L.notes.length) {
    const lines = L.notes.map((line, i) => {
      const m = i === 0 ? /^([^:]{1,40}:)(.*)$/.exec(line) : null;
      const body = m ? `<tspan font-weight="700">${esc(m[1])}</tspan>${esc(m[2])}` : esc(line) || '&#160;';
      return `<text x="${L.cx}" y="${L.notesY + i * 20}" font-size="15" fill="${INK}" text-anchor="middle" xml:space="preserve">${body}</text>`;
    });
    out.push(`<g ${tag('notes', 'notes')}>${lines.join('')}</g>`);
  } else {
    out.push(placeholder('notes', L.cx, L.notesY, 'Double-click to add notes'));
  }

  if (ed) {
    for (const c of canvas.components) {
      for (const t of c.terminals) {
        const p = terminalPoint(c, t);
        const cls = ed.pinClass({ componentId: c.id, terminalId: t.id });
        out.push(
          `<circle class="pin ${cls}" data-kind="pin" data-id="${esc(c.id)}" data-terminal="${esc(t.id)}" cx="${p.x}" cy="${p.y}" r="10"><title>${esc(t.label)}</title></circle>`,
        );
      }
    }
    out.push(ed.extra);
  }
  return out.join('');
}

export function standaloneSvg(doc: DiagramContent, view: Rect): string {
  const { x, y, w, h } = view;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(w)}" height="${Math.round(h)}" viewBox="${x} ${y} ${w} ${h}" font-family="${FONT}">` +
    `<title>${esc(doc.title)}</title><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#fff"/>${renderScene(doc)}</svg>`
  );
}
