import './styles.css';
import { api } from './api.ts';
import { CanvasEditor } from './canvas.ts';
import type { Tool } from './canvas.ts';
import { exportPng, exportSvg } from './export.ts';
import { displayName, emptyCanvas, findPin, fromPin, normalizeCanvas, toPin, wiresAt } from './model.ts';
import { FONT, LIBRARY, WIRE_ROLES, WIRE_STYLE } from './svg-library.ts';
import type { ComponentType, Diagram, DiagramContent, ElectricalComponent, TextLabel, Wire } from './types.ts';
import { validate } from './validator.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Creates an element. Text goes in as text nodes, never as markup. */
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children);
  return el;
}

let currentId: string | null = null;
let savedState = '';
let busy = false;
let keepInspector = false;

const editor = new CanvasEditor($('canvas'), {
  change: () => {
    refreshChrome();
    renderIssues();
    if (!keepInspector) renderInspector();
  },
  select: () => {
    refreshChrome();
    renderInspector();
  },
  notify: toast,
});

const isDirty = (): boolean => !!editor.doc && editor.snapshot() !== savedState;

let toastTimer = 0;
function toast(message: string): void {
  if (!message) return;
  const el = $('toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove('show'), 4500);
}

/** Runs one server action at a time and reports failures. */
async function run(action: () => Promise<void>): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    await action();
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  } finally {
    busy = false;
    refreshChrome();
  }
}

// ---- diagrams -------------------------------------------------------------------

function show(d: Diagram): void {
  currentId = d.id;
  history.replaceState(null, '', `#${d.id}`);
  editor.load({ title: d.title, subtitle: d.subtitle, notes: d.notes, canvas_json: normalizeCanvas(d.canvas_json) });
  savedState = editor.snapshot();
  refreshChrome();
}

async function refreshList(): Promise<void> {
  const list = await api.list();
  $('diagrams').replaceChildren(
    ...list.map((d) => {
      const open = h(
        'button',
        { type: 'button', className: 'open', title: d.title, onclick: () => openDiagram(d.id) },
        h('strong', {}, d.title),
        h('small', {}, new Date(d.updated_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })),
      );
      if (d.id === currentId) open.setAttribute('aria-current', 'true');
      const remove = h('button', { type: 'button', className: 'remove', title: 'Delete diagram', onclick: () => deleteDiagram(d.id, d.title) }, '×');
      remove.setAttribute('aria-label', `Delete ${d.title}`);
      return h('li', {}, open, remove);
    }),
  );
  if (!list.length) $('diagrams').append(h('li', { className: 'empty' }, 'No saved diagrams yet.'));
}

const mayLeave = (): boolean => !isDirty() || confirm('This diagram has unsaved changes. Discard them?');

function openDiagram(id: string): Promise<void> {
  return run(async () => {
    if (id === currentId || !mayLeave()) return;
    show(await api.get(id));
    await refreshList();
  });
}

const blank = (): DiagramContent => ({ title: 'Untitled Wiring Diagram', subtitle: '', notes: '', canvas_json: emptyCanvas() });

function newDiagram(): Promise<void> {
  return run(async () => {
    if (!mayLeave()) return;
    show(await api.create(blank()));
    await refreshList();
  });
}

function deleteDiagram(id: string, title: string): Promise<void> {
  return run(async () => {
    if (!confirm(`Delete "${title}"? This cannot be undone.`)) return;
    await api.remove(id);
    if (id === currentId) {
      currentId = null;
      const [next] = await api.list();
      show(next ? await api.get(next.id) : await api.create(blank()));
    }
    await refreshList();
  });
}

function save(): Promise<void> {
  (document.activeElement as HTMLElement | null)?.blur(); // commit a field being edited
  return run(async () => {
    if (!editor.doc) return;
    const state = editor.snapshot();
    const id = currentId;
    const saved = id ? await api.update(id, JSON.parse(state)) : await api.create(JSON.parse(state));
    if (!id) {
      currentId = saved.id;
      history.replaceState(null, '', `#${saved.id}`);
    }
    savedState = state; // edits made while saving stay marked unsaved
    await refreshList();
  });
}

// ---- toolbar --------------------------------------------------------------------

function refreshChrome(): void {
  const dirty = isDirty();
  $<HTMLButtonElement>('undo').disabled = !editor.canUndo;
  $<HTMLButtonElement>('redo').disabled = !editor.canRedo;
  $<HTMLButtonElement>('save').disabled = !dirty || busy;
  $('save').textContent = busy ? 'Saving…' : dirty ? 'Save' : 'Saved';
  $('fit').textContent = `${Math.round(editor.zoom * 100)}%`;
  $('grid').setAttribute('aria-pressed', String(editor.grid));
  document.title = `${dirty ? '• ' : ''}${editor.doc?.title ?? 'mrwire'}`;
  for (const b of document.querySelectorAll<HTMLElement>('[data-tool]')) {
    b.setAttribute('aria-pressed', String(b.dataset.tool === editor.tool));
  }
}

for (const b of document.querySelectorAll<HTMLElement>('[data-tool]')) {
  b.onclick = () => editor.setTool(b.dataset.tool as Tool);
}
$('undo').onclick = () => editor.undo();
$('redo').onclick = () => editor.redo();
$('zoom-in').onclick = () => editor.zoomBy(1.25);
$('zoom-out').onclick = () => editor.zoomBy(0.8);
$('fit').onclick = () => editor.fit();
$('grid').onclick = () => {
  editor.grid = !editor.grid;
  editor.render();
  refreshChrome();
};
$('new').onclick = newDiagram;
$('save').onclick = save;
const exportArea = () => ($<HTMLSelectElement>('export-area').value === 'sheet' ? editor.sheet() : editor.viewBox);
$('export-svg').onclick = () => exportSvg(editor.doc, exportArea());
$('export-png').onclick = () => exportPng(editor.doc, exportArea()).catch(() => toast('The PNG could not be created.'));

window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    if (document.activeElement) (document.activeElement as HTMLElement).blur();
    if (isDirty()) save();
  }
});
window.addEventListener('beforeunload', (e) => {
  if (isDirty()) e.preventDefault();
});

// ---- palette --------------------------------------------------------------------

for (const type of Object.keys(LIBRARY) as ComponentType[]) {
  const { title, size, art, defaults } = LIBRARY[type];
  const item = h('button', { type: 'button', className: 'palette-item' });
  const box = type === 'junction' ? '-20 -20 40 40' : `-16 -6 ${size.w + 32} ${size.h + (type === 'aqara_t2' ? 30 : 12)}`;
  const inner = type === 'junction' ? '<path d="M-20 0H20M0 0V20" stroke="#111827" stroke-width="4"/><circle r="6" fill="#111827"/>' : art(defaults);
  item.innerHTML = `<svg viewBox="${box}" font-family="${FONT}" aria-hidden="true">${inner}</svg>`;
  item.append(h('span', {}, title));
  item.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const start = { x: e.clientX, y: e.clientY };
    let ghost: HTMLElement | null = null;
    item.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => {
      if (!ghost && Math.hypot(m.clientX - start.x, m.clientY - start.y) > 5) {
        ghost = item.querySelector('svg')!.cloneNode(true) as unknown as HTMLElement;
        ghost.setAttribute('class', 'ghost');
        document.body.append(ghost);
      }
      if (ghost) Object.assign(ghost.style, { left: `${m.clientX}px`, top: `${m.clientY}px` });
    };
    const end = (u: PointerEvent) => {
      item.removeEventListener('pointermove', move);
      item.removeEventListener('pointerup', end);
      item.removeEventListener('pointercancel', end);
      const dragged = ghost !== null;
      ghost?.remove();
      if (u.type === 'pointerup' && dragged && editor.contains(u.clientX, u.clientY)) {
        editor.addComponent(type, editor.toDiagram(u.clientX, u.clientY));
      } else if (u.type === 'pointerup' && !dragged) {
        addAtCenter(type);
      }
    };
    item.addEventListener('pointermove', move);
    item.addEventListener('pointerup', end);
    item.addEventListener('pointercancel', end);
  });
  // Pointer clicks are handled above; this covers keyboard activation.
  item.addEventListener('click', (e) => {
    if (e.detail === 0) addAtCenter(type);
  });
  $('palette').append(item);
}

function addAtCenter(type: ComponentType): void {
  const v = editor.viewBox;
  editor.addComponent(type, { x: v.x + v.w / 2, y: v.y + v.h / 2 });
}

// ---- inspector ------------------------------------------------------------------

/** Commits an inspector edit without rebuilding the form, so keyboard focus survives. */
function apply(edit: () => void, rebuild = false): void {
  keepInspector = !rebuild;
  editor.mutate(edit);
  keepInspector = false;
}

function textField(label: string, value: string, set: (v: string) => void, multi = false): HTMLElement {
  const input = multi ? h('textarea', { value, rows: Math.max(2, value.split('\n').length) }) : h('input', { type: 'text', value });
  input.onchange = () => apply(() => set(input.value.trim()));
  return h('label', { className: 'field' }, label, input);
}

function numberField(label: string, value: number, set: (v: number) => void): HTMLElement {
  const input = h('input', { type: 'number', min: '0', step: 'any', value: String(value) });
  input.onchange = () => {
    const v = input.valueAsNumber;
    if (Number.isFinite(v) && v >= 0) apply(() => set(v));
    else input.value = String(value);
  };
  return h('label', { className: 'field' }, label, input);
}

function selectField<T extends string>(label: string, value: T, options: [T, string][], set: (v: T) => void, rebuild = false): HTMLElement {
  const input = h('select', {}, ...options.map(([v, text]) => h('option', { value: v }, text)));
  input.value = value;
  input.onchange = () => apply(() => set(input.value as T), rebuild);
  return h('label', { className: 'field' }, label, input);
}

function checkField(label: string, checked: boolean, set: (v: boolean) => void): HTMLElement {
  const input = h('input', { type: 'checkbox', checked });
  input.onchange = () => apply(() => set(input.checked));
  return h('label', { className: 'check' }, input, label);
}

const heading = (text: string) => h('div', { className: 'heading' }, h('h2', {}, text));

function actions(duplicate: boolean): HTMLElement {
  const row = h('div', { className: 'actions' });
  if (duplicate) row.append(h('button', { type: 'button', onclick: () => editor.duplicateSelection() }, 'Duplicate'));
  row.append(h('button', { type: 'button', className: 'danger', onclick: () => editor.deleteSelection() }, 'Delete'));
  return row;
}

function renderInspector(): void {
  if (!editor.doc) return;
  const { components, wires, labels } = editor.doc.canvas_json;
  const ids = [...editor.selection];
  let content: Node[];
  if (ids.length > 1) {
    content = [heading(`${ids.length} items selected`), actions(true)];
  } else {
    const component = components.find((c) => c.id === ids[0]);
    const wire = wires.find((w) => w.id === ids[0]);
    const label = labels.find((l) => l.id === ids[0]);
    content = component ? componentForm(component) : wire ? wireForm(wire) : label ? labelForm(label) : documentForm();
  }
  $('inspector').replaceChildren(...content);
}

function documentForm(): Node[] {
  const doc = editor.doc;
  const { legend } = doc.canvas_json;
  return [
    heading('Diagram'),
    textField('Title', doc.title, (v) => (doc.title = v || doc.title)),
    textField('Subtitle', doc.subtitle, (v) => (doc.subtitle = v)),
    textField('Notes', doc.notes, (v) => (doc.notes = v), true),
    checkField('Show legend', legend.visible, (v) => (legend.visible = v)),
  ];
}

function componentForm(c: ElectricalComponent): Node[] {
  const p = c.properties;
  const out: Node[] = [heading(LIBRARY[c.type].title), textField('Name', c.name, (v) => (c.name = v), true)];
  switch (c.type) {
    case 'breaker':
      out.push(
        selectField('Breaker rating', String(p.amperage ?? 15), [['15', '15 A (14 AWG)'], ['20', '20 A (12 AWG)']], (v) => (p.amperage = Number(v))),
      );
      break;
    case 'switch_single':
      out.push(selectField('Style', p.switchStyle ?? 'toggle', [['toggle', 'Toggle'], ['decora', 'Decora']], (v) => (p.switchStyle = v)));
      break;
    case 'outlet_duplex':
      out.push(numberField('Load (A)', p.amperage ?? 0, (v) => (p.amperage = v)), checkField('GFCI (Test / Reset)', !!p.gfci, (v) => (p.gfci = v)));
      break;
    case 'light_fixture':
      out.push(numberField('Load (A)', p.amperage ?? 0, (v) => (p.amperage = v)));
      break;
    case 'aqara_t2': {
      const reroute = () => editor.refreshRoutes(new Set([c.id]), false);
      out.push(
        selectField(
          'Contact mode',
          p.aqaraMode ?? 'wet_contact',
          [['wet_contact', 'Wet contact (switches 120V)'], ['dry_contact', 'Dry contact (isolated)']],
          (v) => {
            p.aqaraMode = v;
            p.jumperBridge = v === 'wet_contact';
            reroute();
          },
          true,
        ),
        checkField('LIN–LOUT jumper fitted', !!p.jumperBridge, (v) => {
          p.jumperBridge = v;
          reroute();
        }),
      );
      break;
    }
    case 'junction':
      out.push(selectField('Style', p.spliceStyle ?? 'dot', [['dot', 'Splice dot'], ['wire_nut', 'Wire nut']], (v) => (p.spliceStyle = v)));
      break;
  }
  if (c.type !== 'junction') {
    out.push(textField('Group label', p.groupLabel ?? '', (v) => (p.groupLabel = v || undefined), true));
    out.push(h('p', { className: 'hint' }, 'Components with the same group label share a dashed box.'));
  }
  const rows = c.terminals.map((t) => {
    const n = wiresAt(editor.doc.canvas_json, { componentId: c.id, terminalId: t.id }).length;
    return h('li', { className: n ? 'used' : '' }, h('span', {}, t.label), h('span', {}, `${n}/${t.connectionLimit}`));
  });
  out.push(h('details', { className: 'terminals' }, h('summary', {}, 'Terminals'), h('ul', {}, ...rows)), actions(true));
  return out;
}

function wireForm(w: Wire): Node[] {
  const end = (pin: ReturnType<typeof fromPin>) => {
    const hit = findPin(editor.doc.canvas_json, pin)!;
    return hit.component.type === 'junction' ? 'Splice' : `${displayName(hit.component)} · ${hit.terminal.label}`;
  };
  const out: Node[] = [
    heading('Wire'),
    h('p', { className: 'route' }, end(fromPin(w)), h('br'), '→ ', end(toPin(w))),
    selectField('Conductor', w.wireType, WIRE_ROLES.map((r) => [r, WIRE_STYLE[r].label]), (v) => editor.setWireType(w, v)),
    textField('Label', w.label, (v) => (w.label = v), true),
  ];
  const row = actions(false);
  if (w.routing === 'manual') {
    row.prepend(
      h('button', { type: 'button', onclick: () => apply(() => { w.routing = 'auto'; editor.route(w); }, true) }, 'Auto-route'),
    );
  }
  out.push(h('p', { className: 'hint' }, 'Drag a segment on the canvas to reshape the wire.'), row);
  return out;
}

function labelForm(l: TextLabel): Node[] {
  return [heading('Text label'), textField('Text', l.text, (v) => (l.text = v || l.text), true), actions(true)];
}

// ---- checks ---------------------------------------------------------------------

function renderIssues(): void {
  const issues = validate(editor.doc.canvas_json);
  const count = $('issue-count');
  count.textContent = issues.length ? String(issues.length) : '';
  count.className = issues[0]?.severity ?? '';
  $('issues').replaceChildren(
    ...issues.map((i) =>
      h('li', {}, h('button', { type: 'button', className: `issue ${i.severity}`, onclick: () => editor.select(i.targets) }, h('b', {}, i.severity), i.message)),
    ),
  );
  if (!issues.length) $('issues').append(h('li', { className: 'empty' }, 'No issues found.'));
}

// ---- start ----------------------------------------------------------------------

run(async () => {
  const list = await api.list();
  const wanted = location.hash.slice(1);
  const id = list.find((d) => d.id === wanted)?.id ?? list[0]?.id;
  show(id ? await api.get(id) : await api.create(blank()));
  await refreshList();
});
