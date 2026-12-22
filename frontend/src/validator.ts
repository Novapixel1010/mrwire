// Non-blocking checks. Terminals become nodes in two graphs: `wired` joins what is
// permanently connected; `closed` also joins across switches and relay contacts, i.e.
// what is connected when everything is switched on.
//
// Aqara T2 model: LIN is live from L, LOUT is the relay common, and LOUT feeds L1 / L2.
import { displayName, findPin, fromPin, toPin, wiresAt } from './model.ts';
import type { PinRef } from './model.ts';
import type { CanvasData, ElectricalComponent, Issue, Severity, Wire } from './types.ts';

const T2_MAX_AMPS = 10;

class Nets {
  private parent = new Map<string, string>();
  find(a: string): string {
    let root = a;
    for (let p = this.parent.get(root); p !== undefined; p = this.parent.get(root)) root = p;
    return root;
  }
  join(a: string, b: string): void {
    const [ra, rb] = [this.find(a), this.find(b)];
    if (ra !== rb) this.parent.set(ra, rb);
  }
  same(a: string, b: string): boolean {
    return this.find(a) === this.find(b);
  }
}

const key = (id: string, terminal: string): string => `${id}\u0000${terminal}`;
const pinKey = (p: PinRef): string => key(p.componentId, p.terminalId);
const amps = (c: ElectricalComponent): number => Math.max(0, Number(c.properties.amperage) || 0);
const fmt = (n: number): string => String(Math.round(n * 100) / 100);

export function validate(canvas: CanvasData): Issue[] {
  const issues: Issue[] = [];
  const add = (severity: Severity, message: string, targets: string[]) => issues.push({ severity, message, targets });
  const of = (type: ElectricalComponent['type']) => canvas.components.filter((c) => c.type === type);
  const breakers = of('breaker');
  const switches = of('switch_single');
  const relays = of('aqara_t2');
  const loads = canvas.components.filter((c) => c.type === 'light_fixture' || c.type === 'outlet_duplex');

  const build = (allClosed: boolean, exceptRelay?: string): Nets => {
    const nets = new Nets();
    for (const w of canvas.wires) nets.join(pinKey(fromPin(w)), pinKey(toPin(w)));
    // Breakers in one panel share its neutral and ground buses.
    for (const b of breakers.slice(1)) {
      nets.join(key(b.id, 'NEUTRAL'), key(breakers[0].id, 'NEUTRAL'));
      nets.join(key(b.id, 'GROUND'), key(breakers[0].id, 'GROUND'));
    }
    for (const o of of('outlet_duplex')) {
      nets.join(key(o.id, 'HOT_1'), key(o.id, 'HOT_2'));
      nets.join(key(o.id, 'NEU_1'), key(o.id, 'NEU_2'));
    }
    for (const r of relays) {
      nets.join(key(r.id, 'L'), key(r.id, 'LIN'));
      if (r.properties.jumperBridge) nets.join(key(r.id, 'LIN'), key(r.id, 'LOUT'));
      if (allClosed && r.id !== exceptRelay) {
        nets.join(key(r.id, 'LOUT'), key(r.id, 'L1'));
        nets.join(key(r.id, 'LOUT'), key(r.id, 'L2'));
      }
    }
    if (allClosed) for (const s of switches) nets.join(key(s.id, 'LINE'), key(s.id, 'LOAD'));
    return nets;
  };
  const wired = build(false);
  const closed = build(true);

  const onHot = (n: string, nets = closed) => breakers.some((b) => nets.same(n, key(b.id, 'HOT')));
  const onNeutral = (n: string, nets = wired) => breakers.some((b) => nets.same(n, key(b.id, 'NEUTRAL')));
  const onGround = (n: string, nets = wired) => breakers.some((b) => nets.same(n, key(b.id, 'GROUND')));
  /** Wires on a net whose colour or pins do not belong there; the likely culprits. */
  const culprits = (n: string): string[] => {
    const net = canvas.wires.filter((w) => closed.same(pinKey(fromPin(w)), n));
    const odd = net.filter((w) => {
      const group = [w.wireType, findPin(canvas, fromPin(w)), findPin(canvas, toPin(w))]
        .map((x) => (typeof x === 'string' ? x : x?.component.type === 'junction' ? undefined : x?.terminal.role))
        .filter((r) => r !== undefined)
        .map((r) => (r === 'neutral' || r === 'ground' ? r : 'hot'));
      return new Set(group).size > 1;
    });
    return (odd.length ? odd : net).map((w) => w.id);
  };

  // Shorts and faults at the source
  let faulted = false;
  for (const b of breakers) {
    const [hot, neutral, ground] = ['HOT', 'NEUTRAL', 'GROUND'].map((t) => key(b.id, t));
    const name = displayName(b);
    for (const [other, label] of [
      [neutral, 'neutral'],
      [ground, 'ground'],
    ]) {
      if (wired.same(hot, other)) {
        faulted = true;
        add('error', `Short circuit: ${name} hot is wired directly to ${label}.`, [b.id, ...culprits(hot)]);
      } else if (closed.same(hot, other)) {
        faulted = true;
        add('error', `Short circuit when switched on: closing a switch or relay ties ${name} hot to ${label} with no load between them.`, [b.id, ...culprits(hot)]);
      }
    }
  }
  if (breakers.length && wired.same(key(breakers[0].id, 'NEUTRAL'), key(breakers[0].id, 'GROUND'))) {
    add('warning', 'Neutral and ground are joined downstream of the panel. They may only be bonded at the service (NEC 250.142(B)).', culprits(key(breakers[0].id, 'NEUTRAL')));
  }
  breakers.forEach((b, i) => {
    const twin = breakers.slice(i + 1).find((o) => closed.same(key(b.id, 'HOT'), key(o.id, 'HOT')));
    if (twin) add('error', `${displayName(b)} and ${displayName(twin)}: two breakers feed the same conductor.`, [b.id, twin.id]);
  });

  // Loads
  for (const c of loads) {
    const outlet = c.type === 'outlet_duplex';
    const name = displayName(c);
    const [hot, neutral, ground] = (outlet ? ['HOT_1', 'NEU_1', 'GROUND'] : ['HOT', 'NEUTRAL', 'GROUND']).map((t) => key(c.id, t));
    if (!faulted && onNeutral(hot)) add('error', `${name}: the HOT terminal is on the neutral conductor.`, [c.id]);
    else if (!onHot(hot)) add('info', `${name}: HOT is not fed from a breaker.`, [c.id]);
    if (!faulted && onHot(neutral)) add('error', `${name}: the NEUTRAL terminal is on a hot conductor (reversed polarity).`, [c.id]);
    else if (!onNeutral(neutral)) add('warning', `${name}: neutral is not connected back to the panel.`, [c.id]);
    if (!onGround(ground)) {
      add('warning', `${name}: equipment ground is not connected (NEC ${outlet ? '406.4' : '410.44'}).`, [c.id]);
    }
  }

  // Switches
  for (const s of switches) {
    const name = displayName(s);
    if (!onGround(key(s.id, 'GROUND'))) add('warning', `${name}: switch is not grounded (NEC 404.9(B)).`, [s.id]);
    if (!faulted && (onNeutral(key(s.id, 'LINE')) || onNeutral(key(s.id, 'LOAD')))) {
      add('warning', `${name}: this switch is wired to the neutral. Switch the hot conductor, not the neutral (NEC 404.2(B)).`, [s.id]);
    }
  }

  // Aqara T2
  for (const r of relays) {
    const name = displayName(r);
    const k = (t: string) => key(r.id, t);
    for (const t of ['COM', 'S1', 'S2']) {
      const wires = wiresAt(canvas, { componentId: r.id, terminalId: t });
      if (onHot(k(t)) || wires.some((w) => w.wireType === 'hot_line')) {
        add('error', `${name}: 120V hot is connected to ${t}. COM, S1 and S2 take only a dry switch contact.`, [r.id, ...wires.map((w) => w.id)]);
      } else if (onNeutral(k(t)) || onGround(k(t))) {
        add('error', `${name}: ${t} is connected to the panel ${onNeutral(k(t)) ? 'neutral' : 'ground'}. COM, S1 and S2 take only a dry switch contact.`, [r.id, ...wires.map((w) => w.id)]);
      }
    }
    if (!onHot(k('L'))) add('warning', `${name}: L is not fed from a breaker.`, [r.id]);
    if (!onNeutral(k('N'))) add('warning', `${name}: N is not connected. The module needs a neutral.`, [r.id]);
    const bridged =
      r.properties.jumperBridge ||
      canvas.wires.some((w) => {
        const [a, b] = [fromPin(w), toPin(w)];
        return a.componentId === r.id && b.componentId === r.id && [a.terminalId, b.terminalId].sort().join() === 'LIN,LOUT';
      });
    if (r.properties.aqaraMode === 'dry_contact' && bridged) {
      add('warning', `${name}: dry contact mode needs the LIN–LOUT jumper removed, or L1 and L2 carry 120V.`, [r.id]);
    } else if (r.properties.aqaraMode !== 'dry_contact' && !bridged) {
      add('warning', `${name}: wet contact mode needs the jumper between LIN and LOUT.`, [r.id]);
    }
    const downstream = build(true, r.id);
    const total = loads
      .filter((c) => {
        const hot = key(c.id, c.type === 'outlet_duplex' ? 'HOT_1' : 'HOT');
        return downstream.same(hot, k('L1')) || downstream.same(hot, k('L2'));
      })
      .reduce((sum, c) => sum + amps(c), 0);
    if (total > T2_MAX_AMPS) add('warning', `${name}: ${fmt(total)}A of load exceeds the module's ${T2_MAX_AMPS}A rating.`, [r.id]);
  }

  // Circuit load
  for (const b of breakers) {
    const fed = loads.filter((c) => closed.same(key(b.id, 'HOT'), key(c.id, c.type === 'outlet_duplex' ? 'HOT_1' : 'HOT')));
    const total = fed.reduce((sum, c) => sum + amps(c), 0);
    const rating = Number(b.properties.amperage) || 15;
    if (total > rating) {
      add('warning', `${displayName(b)}: ${fmt(total)}A of connected load exceeds the ${rating}A breaker.`, [b.id, ...fed.map((c) => c.id)]);
    } else if (total > rating * 0.8) {
      add('info', `${displayName(b)}: ${fmt(total)}A is over 80% of the ${rating}A breaker, the limit for continuous loads (NEC 210.20(A)).`, [b.id]);
    }
  }

  // Conductor colours, where the net is not already reported as faulted
  if (!faulted) {
    const colour = (w: Wire): string | null => {
      const n = pinKey(fromPin(w));
      const hot = onHot(n);
      if (w.wireType === 'neutral' && hot) return 'A white (neutral) wire carries hot. Re-identify it or use black or red (NEC 200.7).';
      if (w.wireType === 'ground' && (hot || onNeutral(n))) return 'A green (ground) wire is used as a current-carrying conductor (NEC 250.119).';
      if (w.wireType !== 'neutral' && w.wireType !== 'ground' && w.wireType !== 'low_voltage_control') {
        if (onNeutral(n)) return 'A hot-coloured wire is connected to neutral. Neutrals must be white or gray (NEC 200.6).';
        if (onGround(n)) return 'A hot-coloured wire is connected to ground. Grounds must be green or bare (NEC 250.119).';
      }
      return null;
    };
    const byMessage = new Map<string, string[]>();
    for (const w of canvas.wires) {
      const m = colour(w);
      if (m) byMessage.set(m, [...(byMessage.get(m) ?? []), w.id]);
    }
    for (const [m, ids] of byMessage) add('warning', m, ids);
  }

  // Terminations
  for (const c of canvas.components) {
    for (const t of c.terminals) {
      const n = wiresAt(canvas, { componentId: c.id, terminalId: t.id }).length;
      if (n > t.connectionLimit) add('warning', `${displayName(c)} ${t.label}: ${n} conductors on a terminal rated for ${t.connectionLimit} (NEC 110.14(A)).`, [c.id]);
      if (c.type === 'junction' && n < 2) add('info', `A splice has ${n ? 'only one conductor' : 'no conductors'}.`, [c.id]);
    }
  }

  const rank = { error: 0, warning: 1, info: 2 };
  return issues.sort((a, b) => rank[a.severity] - rank[b.severity]);
}
