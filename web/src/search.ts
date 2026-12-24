// Port of blindleak/search.py. Which leak sizes stay hidden is kept as one bit per size, split
// over two 30-bit words, so nothing here assumes a bigger leak is always easier to see.
import type { Layout, Option, ScanData } from "./types";

const WORD = 30;
export type Objective = "average" | "worst";
const round = (x: number, d: number) => Math.round(x * 10 ** d) / 10 ** d;

export class Audit {
  readonly ids: string[];       // junctions that can leak
  readonly positions: string[]; // where a sensor may go; all junctions if the network is small enough
  readonly limit: number; // mm
  readonly meter: number | null;
  readonly falseRate: number[];
  readonly allowed: number[];
  readonly unseen: number[];
  readonly seen: number[];
  private lo: Int32Array; // [junction * n + position]
  private hi: Int32Array;
  private n: number;
  private top: number;

  constructor(readonly data: ScanData, threshold: number, meterShare: number | null = null, maxFalse = 0.01) {
    this.ids = data.junctions;
    this.positions = data.positions ?? this.ids;
    const n = (this.n = this.positions.length), count = this.ids.length;
    this.limit = Math.round(threshold * 1000);
    this.meter = meterShare === null ? null : meterShare * data.flow;
    this.top = data.sizes.length - 1;
    this.lo = new Int32Array(count * n);
    this.hi = new Int32Array(count * n);
    for (let j = 0; j < count; j++) for (let s = 0; s <= this.top; s++) {
      if (data.bad[j][s] || (this.meter !== null && data.leak[j][s] >= this.meter)) continue;
      const row = data.drop[j][s], word = s < WORD ? this.lo : this.hi, bit = 1 << (s % WORD);
      for (let c = 0; c < n; c++) if (row[c] < this.limit) word[j * n + c] |= bit;
    }
    this.falseRate = this.positions.map((_, c) => data.noise.filter((d) => d[c] >= this.limit).length / data.noise.length);
    this.allowed = this.positions.map((_, c) => c).filter((c) => this.falseRate[c] <= maxFalse);
    this.unseen = this.ids.map((_, j) => j)
      .filter((j) => !this.allowed.length || this.sizeHidden(j, this.allowed) === this.top);
    const blind = new Set(this.unseen);
    this.seen = this.ids.map((_, j) => j).filter((j) => !blind.has(j));
  }

  index(sensors: string[]) { return sensors.map((s) => this.positions.indexOf(s)); }

  /** Position in data.sizes of the largest leak at j that every one of these sensors misses, or -1. */
  sizeHidden(j: number, positions: number[]): number {
    let lo = -1, hi = -1;
    for (const c of positions) { lo &= this.lo[j * this.n + c]; hi &= this.hi[j * this.n + c]; }
    if (hi) return WORD + 31 - Math.clz32(hi);
    return lo ? 31 - Math.clz32(lo) : -1;
  }

  flowHidden(j: number, positions: number[]): number {
    const s = this.sizeHidden(j, positions);
    return s < 0 ? 0 : this.data.leak[j][s];
  }

  flows(positions: number[]) { return this.ids.map((_, j) => this.flowHidden(j, positions)); }

  score(positions: number[], objective: Objective = "average"): [number, number] {
    const f = this.flows(positions);
    const average = round(f.reduce((a, b) => a + b, 0) / f.length, 6);
    const worst = this.seen.reduce((m, j) => Math.max(m, f[j]), 0);
    return objective === "average" ? [average, worst] : [worst, average];
  }

  describe(positions: number[]): Layout {
    const f = this.flows(positions);
    const from = this.seen.length ? this.seen : f.map((_, j) => j);
    const j = from.reduce((a, b) => (f[b] > f[a] ? b : a));
    const alarms = this.data.noise.filter((day, d) => positions.some((p) => day[p] >= this.limit) ||
      (this.meter !== null && this.data.noiseInflow[d] >= this.meter)).length;
    return {
      sensors: positions.map((p) => this.positions[p]), average: round(f.reduce((a, b) => a + b, 0) / f.length, 3),
      worst: f[j], worst_at: this.ids[j],
      at_cap: f.filter((_, i) => this.sizeHidden(i, positions) === this.top).length,
      false_alarms: round(alarms / this.data.noise.length, 4),
    };
  }

  moveOne(positions: number[], objective: Objective = "average"): [from: number, to: number] | null {
    let best = this.score(positions, objective), move: [number, number] | null = null;
    positions.forEach((old, i) => {
      const rest = [...positions.slice(0, i), ...positions.slice(i + 1)];
      for (const c of this.allowed) {
        if (positions.includes(c)) continue;
        const s = this.score([...rest, c], objective);
        if (less(s, best)) { best = s; move = [old, c]; }
      }
    });
    return move;
  }

  /** Best position for one extra sensor. */
  addOne(positions: number[], objective: Objective = "average"): number | null {
    let best: [number, number] = [Infinity, Infinity], pick: number | null = null;
    for (const c of this.allowed) {
      if (positions.includes(c)) continue;
      const s = this.score([...positions, c], objective);
      if (less(s, best)) { best = s; pick = c; }
    }
    return pick;
  }

  greedy(k: number, objective: Objective = "average"): number[] {
    const chosen: number[] = [];
    while (chosen.length < Math.min(k, this.allowed.length)) {
      let best: [number, number] = [Infinity, Infinity], pick = -1;
      for (const c of this.allowed) {
        if (chosen.includes(c)) continue;
        const s = this.score([...chosen, c], objective);
        if (less(s, best)) { best = s; pick = c; }
      }
      chosen.push(pick);
    }
    return chosen;
  }

  /** Average hidden leak of random layouts drawn from the allowed positions, sorted. */
  random(k: number, random: () => number, draws = 500): number[] {
    return Array.from({ length: draws }, () => {
      const pool = [...this.allowed];
      const pick = Array.from({ length: k }, () => pool.splice(Math.floor(random() * pool.length), 1)[0]);
      return this.score(pick)[0];
    }).sort((a, b) => a - b);
  }
}

const less = (a: [number, number], b: [number, number]) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);

const METERS = [0.1, 0.05];

/** What a utility could do next, scored the same way: nothing, move one, add one, watch the inlet meter. */
export function options(data: ScanData, sensors: string[], threshold: number): Option[] {
  const a = new Audit(data, threshold), s = a.index(sensors);
  const m = a.moveOne(s), extra = a.addOne(s);
  const rows: Option[] = [{ what: "keep", detail: null, ...a.describe(s) }];
  if (m) rows.push({ what: "move", detail: [a.positions[m[0]], a.positions[m[1]]], ...a.describe(s.map((p) => (p === m[0] ? m[1] : p))) });
  if (extra !== null) rows.push({ what: "add", detail: a.positions[extra], ...a.describe([...s, extra]) });
  for (const share of METERS) rows.push({ what: "meter", detail: share, ...new Audit(data, threshold, share).describe(s) });
  return rows;
}
