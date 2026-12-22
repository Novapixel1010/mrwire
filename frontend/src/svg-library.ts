import type {
  ComponentProperties,
  ComponentType,
  Direction,
  ElectricalComponent,
  Point,
  Rect,
  Terminal,
  WireRole,
} from './types.ts';

export const WIRE_STYLE: Record<WireRole, { color: string; outline?: string; label: string; legend: string }> = {
  hot_line: { color: '#111827', label: 'Hot (line)', legend: '120V Hot / Line' },
  neutral: { color: '#F3F4F6', outline: '#4B5563', label: 'Neutral', legend: 'Neutral' },
  switched_load: { color: '#DC2626', label: 'Switched load', legend: 'Switched Load' },
  jumper: { color: '#DC2626', label: 'Jumper', legend: 'Jumper (LIN–LOUT)' },
  low_voltage_control: { color: '#2563EB', label: 'Switch control', legend: 'Switch Control (COM, S1, S2)' },
  ground: { color: '#16A34A', label: 'Ground', legend: 'Equipment Ground' },
};
export const WIRE_ROLES = Object.keys(WIRE_STYLE) as WireRole[];

export const FONT = "'Roboto Condensed', 'Arial Narrow', Roboto, 'Helvetica Neue', Arial, sans-serif";

export const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const INK = '#374151';
const BRASS = '#D9A441';
const SILVER = '#CBD5E1';
const GREEN = '#22A55A';

const term = (
  id: string,
  label: string,
  role: WireRole,
  x: number,
  y: number,
  direction: Direction | undefined,
  connectionLimit = 1,
): Terminal => ({ id, label, role, positionOffset: { x, y }, direction, connectionLimit });

const screw = (x: number, y: number, fill: string, r = 6): string =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}" stroke="${INK}" stroke-width="1.2"/>` +
  `<path d="M${x - r * 0.6} ${y + r * 0.6}L${x + r * 0.6} ${y - r * 0.6}" stroke="${INK}" stroke-width="1.4"/>`;

const caption = (x: number, y: number, s: string, size = 8, extra = ''): string =>
  `<text x="${x}" y="${y}" font-size="${size}" fill="${INK}" text-anchor="middle" ${extra}>${s}</text>`;

export interface Symbol {
  title: string;
  size: { w: number; h: number };
  /** Where the component name is drawn, relative to its origin. */
  name: { x: number; y: number; anchor: 'start' | 'middle'; size?: number };
  defaultName: string;
  defaults: ComponentProperties;
  terminals: Terminal[];
  art: (p: ComponentProperties) => string;
}

function breakerArt(p: ComponentProperties): string {
  const pins = [
    [40, BRASS],
    [80, SILVER],
    [120, GREEN],
  ] as const;
  return (
    `<path d="M-30 40H4" stroke="#111827" stroke-width="4"/>` +
    `<path d="M-30 80H4" stroke="#4B5563" stroke-width="5"/><path d="M-30 80H4" stroke="#F3F4F6" stroke-width="3"/>` +
    `<rect width="100" height="150" rx="6" fill="#D5DADF" stroke="${INK}" stroke-width="1.6"/>` +
    `<rect x="6" y="6" width="88" height="138" rx="4" fill="#E9ECEF" stroke="#9CA3AF"/>` +
    // single-pole breaker
    `<rect x="14" y="24" width="50" height="32" rx="3" fill="#1F2937"/>` +
    `<rect x="19" y="31" width="18" height="18" rx="2" fill="#4B5563"/><rect x="29" y="32.5" width="7" height="15" rx="1.5" fill="#F9FAFB"/>` +
    `<text x="51" y="44" font-size="11" font-weight="700" fill="#fff" text-anchor="middle">${Number(p.amperage) || 15}A</text>` +
    `<path d="M64 40H80" stroke="${INK}" stroke-width="3"/>` +
    // neutral and ground bus bars
    [80, 120]
      .map((y, i) => {
        const fill = i ? '#A7D7B8' : '#DDE3EA';
        const holes = [22, 36, 50].map((x) => screw(x, y, i ? GREEN : SILVER, 4)).join('');
        return `<rect x="12" y="${y - 8}" width="78" height="16" rx="2" fill="${fill}" stroke="${INK}"/>${holes}`;
      })
      .join('') +
    pins.map(([y, c]) => screw(80, y, c)).join('') +
    caption(38, 19, 'HOT') +
    caption(38, 68, 'NEUTRAL') +
    caption(38, 108, 'GROUND')
  );
}

function switchArt(p: ComponentProperties): string {
  const ear = (y: number) =>
    `<circle cx="28" cy="${y}" r="7" fill="#E5E7EB" stroke="${INK}" stroke-width="1.4"/><circle cx="28" cy="${y}" r="2.6" fill="#fff" stroke="${INK}"/>` +
    `<circle cx="52" cy="${y}" r="7" fill="#E5E7EB" stroke="${INK}" stroke-width="1.4"/><circle cx="52" cy="${y}" r="2.6" fill="#fff" stroke="${INK}"/>`;
  const actuator =
    p.switchStyle === 'decora'
      ? `<rect x="27" y="50" width="26" height="60" rx="3" fill="#fff" stroke="${INK}" stroke-width="1.4"/>` +
        `<path d="M27 80H53" stroke="#9CA3AF"/><path d="M36 60H44" stroke="${INK}" stroke-width="1.4"/>`
      : `<rect x="32" y="60" width="16" height="40" rx="2" fill="#E5E7EB" stroke="${INK}" stroke-width="1.4"/>` +
        `<rect x="34.5" y="64" width="11" height="19" rx="2" fill="#fff" stroke="${INK}" stroke-width="1.4"/><path d="M34.5 79H45.5" stroke="#9CA3AF"/>`;
  return (
    ear(8) +
    ear(152) +
    `<rect x="4" y="16" width="72" height="128" rx="5" fill="#AEB6C0" stroke="${INK}" stroke-width="1.6"/>` +
    `<rect x="32" y="4" width="16" height="152" rx="3" fill="#D5DADF" stroke="${INK}" stroke-width="1.2"/>` +
    `<rect x="18" y="28" width="44" height="104" rx="4" fill="#F9FAFB" stroke="${INK}" stroke-width="1.4"/>` +
    screw(40, 11, SILVER, 4) +
    screw(40, 149, SILVER, 4) +
    actuator +
    screw(70, 50, BRASS) +
    screw(70, 110, BRASS) +
    screw(10, 110, GREEN) +
    caption(40, 40, 'LINE', 7) +
    caption(40, 125, 'LOAD', 7)
  );
}

function outletArt(p: ComponentProperties): string {
  const face = (y: number) =>
    `<path d="M27 ${y - 16}Q45 ${y - 25} 63 ${y - 16}V${y + 16}Q45 ${y + 25} 27 ${y + 16}Z" fill="#fff" stroke="${INK}" stroke-width="1.4"/>` +
    // neutral slot (left) is the longer one on a 5-15R; ground pin below
    `<path d="M38 ${y - 11}V${y + 2}" stroke="#111827" stroke-width="2.6"/><path d="M52 ${y - 9}V${y + 1}" stroke="#111827" stroke-width="2.6"/>` +
    `<path d="M41.5 ${y + 13}V${y + 9}A3.5 3.5 0 0 1 48.5 ${y + 9}V${y + 13}Z" fill="#111827"/>`;
  return (
    `<rect x="4" y="8" width="82" height="134" rx="5" fill="#AEB6C0" stroke="${INK}" stroke-width="1.6"/>` +
    `<rect x="18" y="4" width="54" height="142" rx="5" fill="#F3F4F6" stroke="${INK}" stroke-width="1.4"/>` +
    face(40) +
    face(110) +
    (p.gfci
      ? `<rect x="28" y="66" width="16" height="9" rx="1.5" fill="#111827"/><rect x="46" y="66" width="16" height="9" rx="1.5" fill="#DC2626"/>` +
        `<text x="36" y="72.6" font-size="5.5" fill="#fff" text-anchor="middle">TEST</text><text x="54" y="72.6" font-size="5.5" fill="#fff" text-anchor="middle">RESET</text>` +
        `<circle cx="45" cy="80.5" r="1.8" fill="#22C55E"/>`
      : screw(45, 75, SILVER, 4)) +
    screw(80, 40, BRASS) +
    screw(80, 110, BRASS) +
    screw(10, 40, SILVER) +
    screw(10, 110, SILVER) +
    screw(10, 130, GREEN)
  );
}

function lightArt(): string {
  return (
    // leads out of the can
    `<path d="M0 20H46" stroke="#111827" stroke-width="3" fill="none"/>` +
    `<path d="M0 40H20Q30 40 34 33T48 27" stroke="#4B5563" stroke-width="4.4" fill="none"/><path d="M0 40H20Q30 40 34 33T48 27" stroke="#F3F4F6" stroke-width="2.4" fill="none"/>` +
    `<path d="M0 60H12Q28 60 34 46T48 34" stroke="#16A34A" stroke-width="3" fill="none"/>` +
    // spring clips
    `<path d="M40 46L22 72L29 75L44 54ZM106 46L124 72L117 75L102 54Z" fill="#D1D5DB" stroke="${INK}" stroke-width="1.2" stroke-linejoin="round"/>` +
    // can
    `<path d="M46 14V42H100V14Q73 4 46 14Z" fill="#9CA3AF" stroke="${INK}" stroke-width="1.4"/>` +
    `<path d="M46 14Q73 24 100 14" fill="none" stroke="${INK}" stroke-width="1"/><path d="M52 19V40" stroke="#D1D5DB" stroke-width="3"/>` +
    `<path d="M40 38Q73 28 106 38L114 60H32Z" fill="#C5CBD3" stroke="${INK}" stroke-width="1.4"/>` +
    // trim ring and lens
    `<ellipse cx="73" cy="62" rx="50" ry="21" fill="#F3F4F6" stroke="${INK}" stroke-width="1.6"/>` +
    `<ellipse cx="73" cy="60" rx="36" ry="13.5" fill="#D1D5DB" stroke="${INK}" stroke-width="1.2"/>` +
    `<ellipse cx="73" cy="58" rx="26" ry="8.5" fill="#FEF9C3" stroke="#A8A29E"/>` +
    `<path d="M55 57Q66 51 80 52" stroke="#fff" stroke-width="2.4" fill="none" stroke-linecap="round"/>`
  );
}

const AQARA_PINS: [string, string, WireRole, number][] = [
  ['L', 'L', 'hot_line', 1],
  ['N', 'N', 'neutral', 1],
  ['LIN', 'LIN', 'jumper', 2],
  ['LOUT', 'LOUT', 'jumper', 2],
  ['L1', 'L1', 'switched_load', 1],
  ['L2', 'L2', 'switched_load', 1],
  ['COM', 'COM', 'low_voltage_control', 2],
  ['S1', 'S1', 'low_voltage_control', 1],
  ['S2', 'S2', 'low_voltage_control', 1],
];
const aqaraX = (i: number): number => 30 + i * 30;

function aqaraArt(p: ComponentProperties): string {
  const vents: string[] = [];
  for (let i = 0; i < 8; i++) vents.push(`<rect x="${107 + i * 11}" y="2" width="6" height="10" rx="2"/>`);
  for (let i = 0; i < 6; i++) {
    vents.push(`<rect x="2" y="${84 + i * 10}" width="10" height="5" rx="2"/><rect x="288" y="${84 + i * 10}" width="10" height="5" rx="2"/>`);
  }
  const sub: Record<string, string> = { LIN: 'IN', LOUT: 'OUT' };
  return (
    `<rect width="300" height="236" rx="24" fill="#fff" stroke="${INK}" stroke-width="2.4"/>` +
    `<rect x="7" y="7" width="286" height="222" rx="18" fill="#FCFCFD" stroke="#9CA3AF"/>` +
    `<g fill="#E5E7EB" stroke="${INK}">${vents.join('')}</g>` +
    `<text x="150" y="150" font-size="12" fill="#6B7280" text-anchor="middle">${p.aqaraMode === 'dry_contact' ? 'Dry contact (isolated)' : 'Wet contact'}</text>` +
    `<rect x="12" y="198" width="276" height="42" fill="#9CA3AF" stroke="${INK}" stroke-width="1.6"/><path d="M12 204H288" stroke="${INK}"/>` +
    AQARA_PINS.map(([id], i) => {
      const x = aqaraX(i);
      const label = sub[id] ? `L<tspan font-size="9" dy="2">${sub[id]}</tspan>` : id;
      return (
        `<rect x="${x - 13}" y="206" width="26" height="32" rx="2" fill="#D1D5DB" stroke="${INK}"/>${screw(x, 220, '#F3F4F6', 9)}` +
        `<text x="${x}" y="190" font-size="13" fill="#111827" text-anchor="middle">${label}</text>`
      );
    }).join('') +
    (p.jumperBridge
      ? `<path d="M${aqaraX(2)} 220V247Q${aqaraX(2)} 258 ${aqaraX(2) + 11} 258H${aqaraX(3) - 11}Q${aqaraX(3)} 258 ${aqaraX(3)} 247V220" fill="none" stroke="#DC2626" stroke-width="4" stroke-linecap="round"/>`
      : '')
  );
}

export const LIBRARY: Record<ComponentType, Symbol> = {
  breaker: {
    title: '120V Breaker Panel',
    size: { w: 100, h: 150 },
    name: { x: 50, y: 172, anchor: 'middle' },
    defaultName: '120V AC\nBreaker Panel',
    defaults: { voltage: 120, amperage: 15 },
    terminals: [
      term('HOT', 'HOT (breaker)', 'hot_line', 80, 40, 'right'),
      term('NEUTRAL', 'NEUTRAL bus', 'neutral', 80, 80, 'right', 8),
      term('GROUND', 'GROUND bus', 'ground', 80, 120, 'right', 8),
    ],
    art: breakerArt,
  },
  switch_single: {
    title: 'Single-Pole Switch',
    size: { w: 80, h: 160 },
    name: { x: 40, y: 182, anchor: 'middle' },
    defaultName: 'Wall Switch',
    defaults: { voltage: 120, amperage: 15, switchStyle: 'toggle' },
    terminals: [
      term('LINE', 'LINE', 'hot_line', 70, 50, 'right'),
      term('LOAD', 'LOAD', 'switched_load', 70, 110, 'right'),
      term('GROUND', 'GROUND', 'ground', 10, 110, 'left'),
    ],
    art: switchArt,
  },
  outlet_duplex: {
    title: 'Duplex Outlet (5-15R)',
    size: { w: 90, h: 150 },
    name: { x: 45, y: 170, anchor: 'middle' },
    defaultName: 'Duplex Outlet',
    defaults: { voltage: 120, amperage: 1.5, gfci: false },
    terminals: [
      term('HOT_1', 'HOT (top)', 'hot_line', 80, 40, 'right'),
      term('HOT_2', 'HOT (bottom)', 'hot_line', 80, 110, 'right'),
      term('NEU_1', 'NEUTRAL (top)', 'neutral', 10, 40, 'left'),
      term('NEU_2', 'NEUTRAL (bottom)', 'neutral', 10, 110, 'left'),
      term('GROUND', 'GROUND', 'ground', 10, 130, 'left'),
    ],
    art: outletArt,
  },
  light_fixture: {
    title: 'Recessed Light',
    size: { w: 130, h: 90 },
    name: { x: 138, y: 44, anchor: 'start' },
    defaultName: 'Light',
    defaults: { voltage: 120, amperage: 0.1 },
    // Leads, not screws: each is spliced with a wire nut and can take several conductors.
    terminals: [
      term('HOT', 'HOT lead', 'hot_line', 0, 20, 'left', 4),
      term('NEUTRAL', 'NEUTRAL lead', 'neutral', 0, 40, 'left', 4),
      term('GROUND', 'GROUND lead', 'ground', 0, 60, 'left', 4),
    ],
    art: lightArt,
  },
  aqara_t2: {
    title: 'Aqara Dual Relay T2',
    size: { w: 300, h: 240 },
    name: { x: 150, y: 88, anchor: 'middle', size: 20 },
    defaultName: 'Aqara\nDual Relay Module T2',
    defaults: { voltage: 120, amperage: 10, aqaraMode: 'wet_contact', jumperBridge: true },
    terminals: AQARA_PINS.map(([id, label, role, limit], i) => term(id, label, role, aqaraX(i), 220, 'down', limit)),
    art: aqaraArt,
  },
  junction: {
    title: 'Wire Nut / Splice',
    size: { w: 0, h: 0 },
    name: { x: 0, y: 26, anchor: 'middle', size: 12 },
    defaultName: '',
    defaults: { spliceStyle: 'dot' },
    terminals: [term('J', 'Splice', 'hot_line', 0, 0, undefined, 6)],
    art: () => '',
  },
};

export const terminalsFor = (type: ComponentType): Terminal[] => structuredClone(LIBRARY[type].terminals);

export const uid = (prefix: string): string =>
  `${prefix}_${Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('')}`;

export function createComponent(type: ComponentType, position: Point): ElectricalComponent {
  const lib = LIBRARY[type];
  return {
    id: uid(type),
    type,
    name: lib.defaultName,
    position,
    properties: { ...lib.defaults },
    terminals: terminalsFor(type),
  };
}

export function terminalPoint(c: ElectricalComponent, t: Terminal): Point {
  return { x: c.position.x + t.positionOffset.x, y: c.position.y + t.positionOffset.y };
}

/** Space a component occupies, including artwork that hangs outside its body. */
export function bodyRect(c: ElectricalComponent): Rect {
  const { w, h } = LIBRARY[c.type].size;
  const { x, y } = c.position;
  if (c.type === 'junction') return { x: x - 8, y: y - 8, w: 16, h: 16 };
  if (c.type === 'aqara_t2') return { x, y, w, h: h + (c.properties.jumperBridge ? 22 : 0) };
  return { x, y, w, h };
}
