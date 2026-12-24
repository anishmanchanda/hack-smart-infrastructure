export type NodeRow = [id: string, kind: "junction" | "reservoir" | "tank", x: number, y: number];
export type LinkRow = [id: string, from: string, to: string, kind: "pipe" | "pump" | "valve", length: number];
export interface Geometry { nodes: NodeRow[]; links: LinkRow[] }

/** One scanned network. drop is [junction][size][sensor position] in whole millimetres. */
export interface ScanData {
  name: string; hours: number; lockError: number; flow: number; cap: number; sizes: number[]; junctions: string[];
  excluded: string[]; pressure: number[]; even: string[]; geometry: Geometry; locked: string;
  drop: number[][][]; leak: number[][]; coeff: number[][]; bad: number[][];
  noise: number[][]; noiseInflow: number[];
  positions?: string[]; // candidate sensor positions, when a large network limits them
}

export interface Layout {
  sensors: string[]; average: number; worst: number; worst_at: string; at_cap: number; false_alarms: number;
}
export interface Spread { draws: number; median: number; p05: number; p95: number }
export interface Row {
  threshold: number; allowed: number; unseen: string[]; everywhere: Layout | null; start: Layout;
  moved: (Layout & { from: string; to: string }) | null;
  movedForWorst: (Layout & { from: string; to: string }) | null;
  greedy: Layout | null; best: (Layout & { tried: number }) | null; random: Spread | null;
}
export interface Option extends Layout { what: "keep" | "move" | "add" | "meter"; detail: null | string | number | string[] }
export interface Exact { sensors: string[]; average: number; worst: number; worst_at: string }
export interface Quantiles { p05: number; p50: number; p95: number }
export interface TankRow extends Layout {
  mode: "held" | "float" | "free"; threshold: number; movedAverage: number; atHeadline: number; falseAlarmsAtDefault: number;
}
export interface Limit { leak: number; ends: "sensor" | "meter" | "network" | "none" }
export interface Results {
  defaultThreshold: number; start: string[]; table: Row[]; options: Option[];
  randomStarts: { draws: number; averageCut: Quantiles; worstCut: Quantiles; noGain: number } | Record<string, never>;
  naive: Layout & { moved: Layout | null }; naiveExact?: Exact;
  exact: { start: Exact; moved: Exact; movedForWorst: Exact }; tanks?: TankRow[];
  headline: { junction: string; size: number; leak: number; drops: Record<string, number>; exactLimit: number; limitEndsWhen: string; noisyAlarm: number; noisyDays: number; missedHalf: number; missedMost: number };
}

export interface Replay {
  hours: number;
  normal: number[][]; leaking: number[][]; // pressure [hour][scanned junction], metres
  leak: number;                            // mean leak flow, L/s
  limit: Limit;                            // the same leak, grown until something notices
  ms: number;
}
