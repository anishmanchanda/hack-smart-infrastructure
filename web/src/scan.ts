// Port of blindleak/scan.py, so a visitor's own network never leaves the browser.
import { Network, type Run } from "./engine";
import { leakingInp, sections } from "./inp";
import { lock } from "./lock";
import { mulberry } from "./random";
import type { Geometry, Limit, LinkRow, NodeRow, Replay, ScanData } from "./types";

const SMALLEST_SHARE = 0.01, CAP_SHARE = 1.5;
const QUIET_AT = 1000, QUIET_SHARE = 0.01; // mm and share of days, as in scan.py
export const MAX_JUNCTIONS = 400;
const NOISE_NETWORK_SD = 0.03, NOISE_JUNCTION_SD = 0.1, SENSOR_SD = 0.1;

const max = (a: number[]) => a.reduce((m, v) => Math.max(m, v), -Infinity);
const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
const total = (rows: number[][]) => mean(rows.map((r) => r.reduce((s, v) => s + Math.max(v, 0), 0)));

export function geometry(inp: string): Geometry {
  const sec = sections(inp);
  const xy = new Map((sec.COORDINATES ?? []).map((r) => [r[0], [Number(r[1]), Number(r[2])]]));
  const nodes = ([["junction", "JUNCTIONS"], ["reservoir", "RESERVOIRS"], ["tank", "TANKS"]] as const)
    .flatMap(([k, s]) => (sec[s] ?? []).map((r) => [r[0], k, ...(xy.get(r[0]) ?? [0, 0])] as NodeRow));
  const links = ([["pipe", "PIPES"], ["pump", "PUMPS"], ["valve", "VALVES"]] as const)
    .flatMap(([k, s]) => (sec[s] ?? []).map((r) => [r[0], r[1], r[2], k, k === "pipe" ? Number(r[3]) : 0] as LinkRow));
  return { nodes, links };
}

export function evenLayout(geo: Geometry, candidates: string[], k: number): string[] {
  const near = new Map<string, [string, number][]>(geo.nodes.map((n) => [n[0], []]));
  for (const [, a, b, , length] of geo.links) { near.get(a)!.push([b, length]); near.get(b)!.push([a, length]); }
  const m = candidates.map((start) => {
    const best = new Map([[start, 0]]), queue = new Set([start]);
    for (const u of queue) { // relax until nothing improves
      queue.delete(u);
      for (const [v, w] of near.get(u)!) {
        const d = best.get(u)! + w;
        if (d < (best.get(v) ?? Infinity)) { best.set(v, d); queue.add(v); }
      }
    }
    return candidates.map((c) => best.get(c) ?? 1e12);
  });
  const far = m.map(max);
  const chosen = [far.indexOf(Math.min(...far))];
  while (chosen.length < Math.min(k, candidates.length)) {
    const d = candidates.map((_, c) => Math.min(...chosen.map((i) => m[i][c])));
    chosen.push(d.indexOf(max(d)));
  }
  return chosen.map((i) => candidates[i]);
}

/** Four sensors spread evenly over positions that are quiet on normal days and not beside a tank or reservoir. */
export function startingLayout(geo: Geometry, positions: string[], noise: number[][], k: number): string[] {
  const fixed = new Set(geo.nodes.filter((n) => n[1] !== "junction").map((n) => n[0]));
  const beside = new Set(geo.links.filter((l) => fixed.has(l[1]) || fixed.has(l[2])).flatMap((l) => [l[1], l[2]]));
  const good = positions.filter((p, c) => !beside.has(p) && noise.filter((d) => d[c] >= QUIET_AT).length / noise.length <= QUIET_SHARE);
  return evenLayout(geo, good.length >= k ? good : positions, k);
}

export function leakSizes(flow: number, steps: number) {
  const unit = 10 ** (Math.floor(Math.log10(flow * CAP_SHARE)) - 1);
  const low = flow * SMALLEST_SHARE, high = Math.floor((flow * CAP_SHARE) / unit + 0.5) * unit;
  return Array.from({ length: steps }, (_, s) => Number((low * (high / low) ** (s / (steps - 1))).toPrecision(4)));
}

export async function scan(name: string, inp: string, progress: (share: number) => void = () => {},
  opts: { steps?: number; noiseDays?: number; only?: string[] } = {}): Promise<ScanData> {
  const locked = await lock(inp);
  const net = await Network.open(locked), source = await Network.open(inp);
  const count = net.junctions.length;
  if (count < 3) throw new Error("This network has fewer than three junctions, so there is nothing to compare.");
  if (count > MAX_JUNCTIONS) throw new Error(`This network has ${count} junctions. The browser version stops at ${MAX_JUNCTIONS}; use the Python command in the README.`);
  const steps = opts.steps ?? (count <= 120 ? 60 : 30), noiseDays = opts.noiseDays ?? (count <= 120 ? 500 : 200);
  const base = net.run(), original = source.run();
  source.close();
  const lockError = max(base.pressure.map((r, h) => max(r.map((v, j) => Math.abs(v - original.pressure[h][j])))));
  const flow = total(base.demand);
  if (!(flow > 0)) throw new Error("No customer demand was found in this network.");
  const sizes = leakSizes(flow, steps), cap = sizes[steps - 1];
  const use = net.junctions.map((_, j) => j).filter((j) => Math.min(...base.pressure.map((r) => r[j])) > 0);
  if (use.length < 3) throw new Error("Fewer than three junctions have positive pressure all day in this model.");
  const drops = (r: { pressure: number[][] }) =>
    use.map((c) => Math.round(max(r.pressure.map((row, h) => base.pressure[h][c] - row[c])) * 1000));
  const work = use.length * steps + noiseDays;
  const data: ScanData = {
    name, hours: 24, lockError: Number(lockError.toFixed(4)), flow: Number(flow.toFixed(3)), cap, sizes,
    junctions: use.map((j) => net.junctions[j]),
    excluded: net.junctions.filter((_, j) => !use.includes(j)),
    pressure: use.map((j) => mean(base.pressure.map((r) => r[j]))), even: [], geometry: geometry(inp), locked,
    drop: [], leak: [], coeff: [], bad: [], noise: [], noiseInflow: [],
  };
  use.forEach((j, n) => {
    if (opts.only && !opts.only.includes(net.junctions[j])) return;
    progress((n * steps) / work);
    const drop: number[][] = [], leak: number[] = [], coeff: number[] = [], bad: number[] = [];
    for (const size of sizes) {
      const c = Number(net.coefficient(size, data.pressure[n]).toFixed(6));
      const r = net.run({ junction: j, coeff: c });
      drop.push(drops(r));
      leak.push(Number(mean(r.demand.map((d, h) => d[j] - base.demand[h][j])).toFixed(3)));
      coeff.push(c);
      bad.push(r.warned || r.pressure.some((row) => use.some((c) => row[c] <= 0)) ? 1 : 0);
    }
    data.drop.push(drop); data.leak.push(leak); data.coeff.push(coeff); data.bad.push(bad);
  });
  const rnd = mulberry(2026);
  const normal = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
  for (let d = 0; d < noiseDays; d++) {
    if (d % 20 === 0) progress((use.length * steps + d) / work);
    const all = 1 + NOISE_NETWORK_SD * normal();
    const r = net.run(undefined, base.demand.map((row) => row.map(() => Math.max(0, all * (1 + NOISE_JUNCTION_SD * normal())))));
    data.noise.push(use.map((c) => Math.round(1000 * max(r.pressure.map((row, h) => base.pressure[h][c] - row[c] + SENSOR_SD * normal())))));
    data.noiseInflow.push(Number((total(r.demand) - flow).toFixed(3)));
  }
  data.even = startingLayout(data.geometry, data.junctions, data.noise, 4);
  net.close();
  return data;
}

/** Run the normal and the leaking file from scratch, exactly as the downloads would run. */
export async function replay(data: ScanData, junction: string, size: number, sensors: string[], threshold: number,
  meter: number | null = null): Promise<Replay> {
  const t0 = performance.now(), coeff = data.coeff[data.junctions.indexOf(junction)][size];
  const a = await Network.open(data.locked), b = await Network.open(leakingInp(data.locked, junction, coeff));
  const base = a.run(), bad = b.run();
  const cols = data.junctions.map((i) => a.junctions.indexOf(i)), at = a.junctions.indexOf(junction);
  const ms = performance.now() - t0, limit = trueLimit(a, base, data, at, size, sensors, threshold, meter);
  a.close(); b.close();
  return {
    hours: data.hours, normal: base.pressure.map((r) => cols.map((c) => r[c])),
    leaking: bad.pressure.map((r) => cols.map((c) => r[c])),
    leak: mean(bad.demand.map((r, h) => r[at] - base.demand[h][at])), ms, limit,
  };
}

/** Grow a hidden leak past its place on the size grid and bisect the point where something notices it. */
function trueLimit(net: Network, base: Run, data: ScanData, junction: number, size: number, sensors: string[],
  threshold: number, meter: number | null): Limit {
  const at = sensors.map((s) => net.junctions.indexOf(s)), use = data.junctions.map((j) => net.junctions.indexOf(j));
  const pressure = mean(base.pressure.map((r) => r[junction]));
  const test = (nominal: number): Limit => {
    const r = net.run({ junction, coeff: net.coefficient(nominal, pressure) });
    const leak = mean(r.demand.map((d, h) => d[junction] - base.demand[h][junction]));
    const sensor = at.some((c) => r.pressure.some((row, h) => base.pressure[h][c] - row[c] >= threshold));
    const failed = r.warned || r.pressure.some((row) => use.some((c) => row[c] <= 0));
    return { leak, ends: sensor ? "sensor" : meter !== null && leak >= meter ? "meter" : failed ? "network" : "none" };
  };
  if (size === data.sizes.length - 1) return test(data.sizes[size]);
  let lo = data.sizes[size], hi = data.sizes[size + 1], hidden = test(lo), seen = test(hi);
  if (hidden.ends !== "none") return hidden; // this leak is already caught
  for (let n = 0; n < 12; n++) {
    const mid = (lo + hi) / 2, r = test(mid);
    if (r.ends === "none") { lo = mid; hidden = r; } else { hi = mid; seen = r; }
  }
  return { leak: hidden.leak, ends: seen.ends };
}
