export type WireRole =
  | 'hot_line'
  | 'neutral'
  | 'switched_load'
  | 'low_voltage_control'
  | 'ground'
  | 'jumper';

/** `junction` (a splice / wire nut) extends the five device types. */
export type ComponentType =
  | 'breaker'
  | 'switch_single'
  | 'outlet_duplex'
  | 'light_fixture'
  | 'aqara_t2'
  | 'junction';

export interface Point {
  x: number;
  y: number;
}

export interface Rect extends Point {
  w: number;
  h: number;
}

export type Direction = 'left' | 'right' | 'up' | 'down';

export interface Terminal {
  id: string;
  label: string;
  role: WireRole;
  positionOffset: Point;
  /** Side the conductor leaves from. Omitted on splices, which accept any side. */
  direction?: Direction;
  connectionLimit: number;
}

export interface ComponentProperties {
  voltage?: number;
  /** Breaker rating, or the load current of a fixture / receptacle. */
  amperage?: number;
  gfci?: boolean;
  aqaraMode?: 'wet_contact' | 'dry_contact';
  jumperBridge?: boolean;
  /** Components sharing a label are drawn inside one dashed group box. */
  groupLabel?: string;
  switchStyle?: 'toggle' | 'decora';
  spliceStyle?: 'dot' | 'wire_nut';
}

export interface ElectricalComponent {
  id: string;
  type: ComponentType;
  name: string;
  position: Point;
  properties: ComponentProperties;
  terminals: Terminal[];
}

export interface Wire {
  id: string;
  fromComponentId: string;
  fromTerminalId: string;
  toComponentId: string;
  toTerminalId: string;
  wireType: WireRole;
  colorHex: string;
  /** Bends between the two terminals, exactly as drawn. */
  pathPoints: Point[];
  /** `auto` wires are re-routed when things move; `manual` ones keep their bends. */
  routing: 'auto' | 'manual';
  label: string;
}

export interface TextLabel {
  id: string;
  text: string;
  position: Point;
}

export interface CanvasData {
  version: 1;
  components: ElectricalComponent[];
  wires: Wire[];
  labels: TextLabel[];
  legend: { visible: boolean; text: Partial<Record<WireRole, string>> };
}

export interface DiagramContent {
  title: string;
  subtitle: string;
  notes: string;
  canvas_json: CanvasData;
}

export interface Diagram extends DiagramContent {
  id: string;
  created_at: string;
  updated_at: string;
}

export type DiagramSummary = Pick<Diagram, 'id' | 'title' | 'subtitle' | 'updated_at'>;

export type Severity = 'error' | 'warning' | 'info';

export interface Issue {
  severity: Severity;
  message: string;
  /** Component and wire ids to select when the issue is clicked. */
  targets: string[];
}
