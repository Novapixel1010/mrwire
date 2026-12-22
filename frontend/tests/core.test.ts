import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { connectError, normalizeCanvas, wirePoints } from '../src/model.ts';
import { autoRoute, moveSegment, moveStart, normalize, pathHitsRect } from '../src/routing.ts';
import { standaloneSvg } from '../src/scene.ts';
import { WIRE_STYLE, bodyRect, createComponent } from '../src/svg-library.ts';
import type { CanvasData, ComponentType, Point, WireRole } from '../src/types.ts';
import { validate } from '../src/validator.ts';

const seed = JSON.parse(readFileSync(new URL('../../backend/seed.json', import.meta.url), 'utf8'));
const seedCanvas = (): CanvasData => normalizeCanvas(structuredClone(seed.canvas_json));

function build(parts: Record<string, [ComponentType, object?]>, wires: [string, string, WireRole?][]): CanvasData {
  return normalizeCanvas({
    components: Object.entries(parts).map(([id, [type, properties]]) => {
      const c = createComponent(type, { x: 0, y: 0 });
      return { ...c, id, name: id, properties: { ...c.properties, ...properties } };
    }),
    wires: wires.map(([a, b, wireType = 'hot_line'], i) => {
      const [fromComponentId, fromTerminalId] = a.split('.');
      const [toComponentId, toTerminalId] = b.split('.');
      return { id: `w${i}`, fromComponentId, fromTerminalId, toComponentId, toTerminalId, wireType };
    }),
  });
}
const expectIssue = (c: CanvasData, pattern: RegExp) => {
  const found = validate(c).map((i) => `${i.severity}: ${i.message}`);
  assert.ok(found.some((m) => pattern.test(m)), `${pattern} not in:\n${found.join('\n')}`);
};
const orthogonal = (pts: Point[]) => pts.slice(1).every((q, i) => q.x === pts[i].x || q.y === pts[i].y);

test('seed diagram is clean, complete and orthogonal', () => {
  const c = seedCanvas();
  assert.equal(c.wires.length, seed.canvas_json.wires.length);
  assert.deepEqual(validate(c), []);
  for (const w of c.wires) {
    const pts = wirePoints(c, w);
    assert.ok(orthogonal(pts), w.id);
    assert.equal(w.colorHex, WIRE_STYLE[w.wireType].color);
  }
  for (const [i, s] of (seed.canvas_json.components as any[]).entries()) assert.deepEqual(s.terminals, JSON.parse(JSON.stringify(c.components[i].terminals)));
});

const light: [string, string, WireRole][] = [
  ['b.NEUTRAL', 'l.NEUTRAL', 'neutral'],
  ['b.GROUND', 'l.GROUND', 'ground'],
];

test('detects shorts, direct and through a switch', () => {
  expectIssue(build({ b: ['breaker'], j: ['junction'] }, [['b.HOT', 'j.J'], ['j.J', 'b.NEUTRAL']]), /error: Short circuit: b hot is wired directly to neutral/);
  expectIssue(build({ b: ['breaker'], s: ['switch_single'] }, [['b.HOT', 's.LINE'], ['s.LOAD', 'b.NEUTRAL']]), /Short circuit when switched on/);
  const ok = validate(build({ b: ['breaker'], l: ['light_fixture'] }, [['b.HOT', 'l.HOT'], ...light]));
  assert.deepEqual(ok, []);
});

test('detects missing neutral and ground, reversed polarity and overload', () => {
  const bare = build({ b: ['breaker'], l: ['light_fixture'] }, [['b.HOT', 'l.HOT']]);
  expectIssue(bare, /neutral is not connected/);
  expectIssue(bare, /ground is not connected/);
  expectIssue(build({ b: ['breaker'], l: ['light_fixture'] }, [['b.HOT', 'l.NEUTRAL'], ['b.NEUTRAL', 'l.HOT', 'neutral']]), /reversed polarity/);
  const heavy = (rating: number) =>
    build({ b: ['breaker', { amperage: rating }], l: ['light_fixture', { amperage: 16.5 }] }, [['b.HOT', 'l.HOT'], ...light]);
  expectIssue(heavy(15), /16.5A of connected load exceeds the 15A breaker/);
  expectIssue(heavy(20), /over 80% of the 20A/);
});

test('checks the Aqara T2', () => {
  const t2 = (props: object, wires: [string, string, WireRole?][] = []) => build({ b: ['breaker'], t: ['aqara_t2', props], s: ['switch_single'] }, wires);
  expectIssue(t2({ jumperBridge: false }), /wet contact mode needs the jumper/);
  expectIssue(t2({ aqaraMode: 'dry_contact', jumperBridge: true }), /dry contact mode needs the LIN–LOUT jumper removed/);
  for (const c of [t2({ jumperBridge: false }, [['t.LIN', 't.LOUT', 'jumper']]), t2({ aqaraMode: 'dry_contact', jumperBridge: false })]) {
    assert.ok(!validate(c).some((i) => /jumper/.test(i.message)));
  }
  for (const pin of ['S1', 'S2', 'COM']) expectIssue(t2({}, [['b.HOT', `t.${pin}`]]), new RegExp(`error: t: 120V hot is connected to ${pin}`));
  // The reference picture feeds neutral into the wall switch that drives COM / S1.
  expectIssue(t2({}, [['b.NEUTRAL', 's.LINE', 'neutral'], ['s.LINE', 't.COM', 'low_voltage_control']]), /COM is connected to the panel neutral/);
});

test('terminal limits are enforced', () => {
  const c = build({ b: ['breaker'], l: ['light_fixture'], m: ['light_fixture'] }, [['b.HOT', 'l.HOT']]);
  const pin = (componentId: string, terminalId: string) => ({ componentId, terminalId });
  assert.match(connectError(c, pin('b', 'HOT'), pin('m', 'HOT'))!, /accepts 1 conductor/);
  assert.match(connectError(c, pin('l', 'HOT'), pin('b', 'HOT'))!, /already connected/);
  assert.equal(connectError(c, pin('l', 'HOT'), pin('m', 'HOT')), null);
});

test('auto-routing is orthogonal and clears components', () => {
  const a = createComponent('breaker', { x: 0, y: 0 });
  const b = createComponent('light_fixture', { x: 500, y: 300 });
  const wall = { x: 200, y: -200, w: 100, h: 700 };
  const from = { point: { x: 80, y: 40 }, direction: 'right' as const, rect: bodyRect(a) };
  const to = { point: { x: 500, y: 320 }, direction: 'left' as const, rect: bodyRect(b) };
  const pts = [from.point, ...autoRoute(from, to, [bodyRect(a), bodyRect(b), wall], []), to.point];
  assert.ok(orthogonal(pts), JSON.stringify(pts));
  assert.ok(!pathHitsRect(pts, wall));
  assert.equal(pts[1].y, 40);
  assert.equal(pts.at(-2)!.y, 320);
});

test('bend editing keeps terminals fixed and lines square', () => {
  const pts = [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 80 }, { x: 100, y: 80 }];
  for (let i = 0; i < 3; i++) {
    const out = moveSegment(pts, i, { x: 70, y: 30 });
    assert.ok(orthogonal(out));
    assert.deepEqual([out[0], out.at(-1)], [pts[0], pts[3]]);
  }
  const straight = moveSegment([{ x: 0, y: 0 }, { x: 90, y: 0 }], 0, { x: 40, y: 50 });
  assert.ok(orthogonal(straight) && straight.some((p) => p.y === 50));
  assert.deepEqual(moveStart(pts, 10, 20)[0], { x: 10, y: 20 });
  assert.ok(orthogonal(moveStart(pts, 10, 20)));
  assert.deepEqual(normalize([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 9, y: 0 }]), [{ x: 0, y: 0 }, { x: 9, y: 0 }]);
});

test('untrusted canvas data is normalised and escaped', () => {
  const evil = '"><script>alert(1)</script>';
  const c = normalizeCanvas({
    components: [
      { id: evil, type: 'light_fixture', name: evil, position: { x: evil, y: 3 }, properties: { groupLabel: evil } },
      { id: 'b', type: 'breaker', name: '', position: {}, properties: { amperage: evil } },
      { type: 'constructor' },
      null,
    ],
    wires: [{ fromComponentId: 'nope', toComponentId: 'b' }],
    labels: [{ text: evil }],
  });
  assert.equal(c.components.length, 2);
  assert.equal(c.wires.length, 0);
  const svg = standaloneSvg({ title: evil, subtitle: evil, notes: evil, canvas_json: c }, { x: 0, y: 0, w: 10, h: 10 });
  assert.ok(!svg.includes('<script'));
  assert.deepEqual(normalizeCanvas(null).components, []);
});
