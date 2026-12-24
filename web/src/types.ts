export type NodeRow = [id: string, kind: "junction" | "reservoir" | "tank", x: number, y: number];
export type LinkRow = [id: string, from: string, to: string, kind: "pipe" | "pump" | "valve", length: number];
export interface Geometry { nodes: NodeRow[]; links: LinkRow[] }

/** One scanned network. drop is [junction][size][position] in whole millimetres. */
export interface ScanData {
  name: string; hours: number; lockError: number; flow: number; cap: number; sizes: number[]; junctions: string[];
  excluded: string[]; pressure: number[]; even: string[]; geometry: Geometry; locked: string;
  drop: number[][][]; leak: number[][]; coeff: number[][]; bad: number[][];
  noise: number[][]; noiseInflow: number[];
}

export interface Layout {
  sensors: string[]; average: number; worst: number; worst_at: string; at_cap: number; false_alarms: number;
}
export interface Spread { draws: number; median: number; p05: number; p95: number }
export interface Row {
  threshold: number; allowed: number; unseen: string[]; start: Layout;
  moved: (Layout & { from: string; to: string }) | null;
  movedForWorst: (Layout & { from: string; to: string }) | null;
  greedy: Layout | null; best: (Layout & { tried: number }) | null; random: Spread | null;
}
export interface Results {
  defaultThreshold: number; start: string[]; table: Row[];
  headline: { junction: string; size: number; leak: number; drops: Record<string, number>; exactLimit: number; limitEndsWhen: string };
}

export interface Replay {
  hours: number;
  normal: number[][]; leaking: number[][]; // pressure [hour][scanned junction], metres
  leak: number;                            // mean leak flow, L/s
  ms: number;
}
