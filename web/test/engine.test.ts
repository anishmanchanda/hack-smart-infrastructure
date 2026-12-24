import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { wasm } from "../src/engine";
import { leakingInp } from "../src/inp";
import { lock } from "../src/lock";
import { replay, scan, startingLayout } from "../src/scan";
import { Audit, options } from "../src/search";
import type { Results, ScanData } from "../src/types";

const root = new URL("../..", import.meta.url).pathname;
const text = (p: string) => readFileSync(decodeURIComponent(root) + p, "utf8");
const load = (key: string) => ({
  data: JSON.parse(text(`web/public/data/${key}.json`)) as ScanData,
  results: JSON.parse(text(`web/public/data/${key}.results.json`)) as Results,
  inp: text(`networks/${key.replace("n", "N")}.inp`),
});
const nets = { net3: load("net3"), net1: load("net1"), ky4: load("ky4") };

beforeAll(() => {
  wasm.binary = readFileSync(decodeURIComponent(root) + "web/node_modules/epanet-js/dist/engines/v2.2/EpanetEngine.wasm");
});

describe.each(["net3", "net1", "ky4"] as const)("%s: browser code against saved Python results", (key) => {
  const { data, results, inp } = nets[key];

  it("writes the same state-locked model", async () => {
    expect(await lock(inp)).toBe(data.locked);
  });

  it("picks the same even layout", () => {
    expect(startingLayout(data.geometry, data.positions ?? data.junctions, data.noise, 4)).toEqual(data.even);
  });

  it.skipIf(key === "ky4")("simulates the same readings", async () => {
    const only = key === "net1" ? data.junctions : data.junctions.filter((id) => ["119", "127", "40", "601"].includes(id));
    const fresh = await scan(key, inp, undefined, { only, noiseDays: 5 });
    expect(fresh.sizes).toEqual(data.sizes);
    only.forEach((id, n) => {
      const j = data.junctions.indexOf(id);
      fresh.drop[n].forEach((row, s) => row.forEach((mm, c) => expect(Math.abs(mm - data.drop[j][s][c])).toBeLessThanOrEqual(1)));
      fresh.leak[n].forEach((q, s) => expect(q).toBeCloseTo(data.leak[j][s], 2));
      expect(fresh.bad[n]).toEqual(data.bad[j]);
    });
  });

  it("reaches the same search results at every threshold", () => {
    for (const row of results.table.filter((r) => key !== "ky4" || r.threshold === 1)) {
      const a = new Audit(data, row.threshold), s = a.index(results.start);
      expect(a.allowed.length).toBe(row.allowed);
      expect(a.unseen.map((j) => a.ids[j])).toEqual(row.unseen);
      expect(a.describe(s)).toEqual(row.start);
      for (const [objective, saved] of [["average", row.moved], ["worst", row.movedForWorst]] as const) {
        const m = a.moveOne(s, objective);
        expect(m && [a.positions[m[0]], a.positions[m[1]]]).toEqual(saved && [saved.from, saved.to]);
      }
      if (row.greedy) expect(a.describe(a.greedy(row.greedy.sensors.length))).toEqual(row.greedy);
    }
  });

  it("scores the same options", () => {
    expect(options(data, results.start, results.defaultThreshold)).toEqual(results.options);
  });

  it("replays the headline leak within 1 mm and stays below the alarm", async () => {
    const h = results.headline;
    const r = await replay(data, h.junction, h.size, results.start, results.defaultThreshold);
    expect(r.limit.leak / h.exactLimit).toBeCloseTo(1, 2);
    expect(r.limit.ends).toBe("sensor");
    expect(r.leak).toBeCloseTo(h.leak, 2);
    for (const [id, saved] of Object.entries(h.drops)) {
      const c = data.junctions.indexOf(id);
      const drop = Math.max(...r.normal.map((row, hour) => row[c] - r.leaking[hour][c]));
      expect(Math.abs(drop - saved)).toBeLessThan(0.001);
      expect(drop).toBeLessThan(results.defaultThreshold);
    }
  });
});

it("adds the inlet meter to both detection and false alarms", () => {
  const { data, results } = nets.net3;
  const plain = new Audit(data, 1), metered = new Audit(data, 1, 0.05), s = plain.index(results.start);
  expect(metered.describe(s).worst).toBeLessThan(0.05 * data.flow);
  expect(metered.describe(s).false_alarms).toBeGreaterThanOrEqual(plain.describe(s).false_alarms);
});

it("does not assume that bigger leaks are easier to see", () => {
  const data = { ...nets.net1.data, junctions: ["a", "b"], sizes: [1, 2, 3], leak: [[1, 2, 3], [1, 2, 3]], bad: [[0, 0, 0], [0, 0, 0]],
    drop: [[[0, 0], [5000, 0], [0, 5000]], [[0, 0], [5000, 5000], [5000, 5000]]], noise: [[0, 0]], noiseInflow: [0] };
  const a = new Audit(data, 1);
  expect(a.flowHidden(0, [0])).toBe(3); // size 2 is caught, size 3 is not
  expect(a.flowHidden(0, [0, 1])).toBe(1);
});

it("replaces, not repeats, an emitter the model already had", () => {
  const out = leakingInp("[EMITTERS]\nA 1.5\nB 2\n\n[CURVES]\n", "A", 0.5);
  expect(out).toBe("[EMITTERS]\nB 2\nA 2.000000\n\n[CURVES]\n");
});

it("explains a file EPANET cannot read", async () => {
  await expect(scan("x", "[JUNCTIONS]\nA 1 1\n[PIPES]\nP A Z 1 1 1\n[END]\n")).rejects.toThrow(/EPANET could not read/);
});
