// Browser twin of blindleak/engine.py: the same EPANET 2.2 solver, compiled to WebAssembly.
// Pressure in metres of water, flow in litres per second.
import { Project } from "epanet-js";
import { Workspace } from "epanet-js/slim";
import { EpanetEngine } from "epanet-js/engines/v2.2";

export const HOUR = 3600;
// EPANET toolkit codes, widened to number so they fit the library's enum parameters
export const EN: Record<
  "BASEDEMAND" | "EMITTER" | "DEMAND" | "HEAD" | "PRESSURE" | "NODES" | "LINKS" | "DURATION" | "HYDSTEP" |
  "PATTERNSTEP" | "PATTERNSTART" | "INITFLOW" | "STATUS", number> = {
  BASEDEMAND: 1, EMITTER: 3, DEMAND: 9, HEAD: 10, PRESSURE: 11, NODES: 0, LINKS: 2,
  DURATION: 0, HYDSTEP: 1, PATTERNSTEP: 3, PATTERNSTART: 4, INITFLOW: 10, STATUS: 11,
};
const LPS_PER_UNIT = [28.316846592, 0.0630901964, 43.8126363889, 52.6168042, 14.2764101568,
  1, 1 / 0.06, 1000 / 86.4, 1 / 3.6, 1 / 86.4];
const M_PER_PSI = 0.3048 / 0.4333;

/** Set by tests, where there is no server to fetch the WebAssembly file from. */
export const wasm: { binary?: Uint8Array } = {};

export interface Run {
  pressure: number[][]; // [hour][junction]
  demand: number[][];
  warned: boolean;
}

export async function openProject(inp: string) {
  const ws = new Workspace();
  const quiet = { print: () => {}, printErr: () => {} };
  await ws.loadModuleVersion(() => EpanetEngine((wasm.binary ? { ...quiet, wasmBinary: wasm.binary } : quiet) as never) as never);
  const project = new Project(ws as never);
  // The library prints warnings; the caller needs to know about them instead
  const flag = { warned: false };
  (project as unknown as { _checkError(code: number): void })._checkError = (code) => {
    if (code >= 100) throw new Error(ws.getError(code));
    if (code > 0) flag.warned = true;
  };
  ws.writeFile("model.inp", inp);
  try {
    project.open("model.inp", "report.rpt", "out.bin");
  } catch (e) {
    let detail = "";
    try {
      detail = ws.readFile("report.rpt").split("\n").find((l) => /error 2\d\d/i.test(l))?.trim() ?? "";
    } catch { /* no report was written */ }
    throw new Error(`EPANET could not read this file. ${detail || (e as Error).message}`);
  }
  return { project, flag };
}

export class Network {
  junctions: string[] = [];
  private jIndex: number[] = [];
  private baseDemand: number[] = [];
  private ownEmitter: number[] = [];
  readonly flow: number;
  readonly head: number;

  private constructor(private p: Project, private flag: { warned: boolean }, readonly hours: number,
    readonly exponent: number) {
    p.setTimeParameter(EN.DURATION, hours * HOUR);
    const units = p.getFlowUnits() as number;
    this.flow = LPS_PER_UNIT[units];
    this.head = units <= 4 ? M_PER_PSI : 1;
    for (let i = 1; i <= p.getCount(EN.NODES); i++) {
      if ((p.getNodeType(i) as number) !== 0) continue;
      this.jIndex.push(i);
      this.junctions.push(p.getNodeId(i));
      this.baseDemand.push(p.getNodeValue(i, EN.BASEDEMAND));
      this.ownEmitter.push(p.getNodeValue(i, EN.EMITTER));
    }
    p.openH();
  }

  static async open(inp: string, hours = 24) {
    const { project, flag } = await openProject(inp);
    const m = /^\s*EMITTER\s+EXPONENT\s+([\d.]+)/im.exec(inp);
    return new Network(project, flag, hours, m ? parseFloat(m[1]) : 0.5);
  }

  close() {
    this.p.closeH();
    this.p.close();
  }

  run(leak?: { junction: number; coeff: number }, demandFactor?: number[][]): Run {
    const { p, jIndex, flow, head } = this;
    const pressure: number[][] = [], demand: number[][] = [];
    this.flag.warned = false;
    if (leak) p.setNodeValue(jIndex[leak.junction], EN.EMITTER, this.ownEmitter[leak.junction] + leak.coeff);
    try {
      p.initH(EN.INITFLOW);
      let now = 0, lastHour = -1;
      for (;;) {
        if (demandFactor) {
          const hour = Math.min(Math.floor(now / HOUR), this.hours);
          if (hour !== lastHour) {
            this.baseDemand.forEach((d, j) => d && p.setNodeValue(jIndex[j], EN.BASEDEMAND, d * demandFactor[hour][j]));
            lastHour = hour;
          }
        }
        const t = p.runH();
        if (t % HOUR === 0 && t / HOUR <= this.hours) {
          pressure[t / HOUR] = jIndex.map((i) => p.getNodeValue(i, EN.PRESSURE) * head);
          demand[t / HOUR] = jIndex.map((i) => p.getNodeValue(i, EN.DEMAND) * flow);
        }
        const step = p.nextH();
        if (step <= 0) break;
        now = t + step;
      }
    } finally {
      if (leak) p.setNodeValue(jIndex[leak.junction], EN.EMITTER, this.ownEmitter[leak.junction]);
      if (demandFactor) this.baseDemand.forEach((d, j) => d && p.setNodeValue(jIndex[j], EN.BASEDEMAND, d));
    }
    return { pressure, demand, warned: this.flag.warned };
  }

  coefficient(nominalLps: number, pressureM: number) {
    return nominalLps / this.flow / (pressureM / this.head) ** this.exponent;
  }
}
