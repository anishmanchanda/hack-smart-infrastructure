// Port of blindleak/lock.py. Tests check that both write the same file.
import { EN, HOUR, openProject } from "./engine";
import { KEEP, sections, type Rows } from "./inp";

const fixed = (x: number) => (Math.floor(x * 10000 + 0.5) / 10000 + 0).toFixed(4);

function pattern(name: string, values: number[]): Rows {
  const rows: Rows = [];
  for (let i = 0; i < values.length; i += 6) rows.push([name, ...values.slice(i, i + 6).map(fixed)]);
  return rows;
}

export async function lock(inp: string, hours = 24): Promise<string> {
  const sec = sections(inp);
  const { project: p } = await openProject(inp);
  p.setTimeParameter(EN.DURATION, hours * HOUR);
  if (p.getTimeParameter(EN.HYDSTEP) > HOUR) p.setTimeParameter(EN.HYDSTEP, HOUR);
  const step = p.getTimeParameter(EN.PATTERNSTEP), start = p.getTimeParameter(EN.PATTERNSTART);
  const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
  const tanks = range(p.getCount(EN.NODES)).filter((i) => (p.getNodeType(i) as number) === 2);
  const links = range(p.getCount(EN.LINKS)).filter((i) => [1, 2].includes(p.getLinkType(i) as number));
  const heads = tanks.map(() => [] as number[]), state = links.map(() => [] as number[]);
  p.openH();
  p.initH(EN.INITFLOW);
  for (;;) {
    const t = p.runH();
    if (t % HOUR === 0) {
      tanks.forEach((i, k) => heads[k].push(p.getNodeValue(i, EN.HEAD)));
      links.forEach((i, k) => state[k].push(p.getLinkValue(i, EN.STATUS) > 0 ? 1 : 0));
    }
    if (p.nextH() <= 0) break;
  }
  p.closeH();
  const tankIds = tanks.map((i) => p.getNodeId(i));
  const ids = new Map(["PIPES", "PUMPS"].flatMap((k) => (sec[k] ?? []).map((r) => [p.getLinkIndex(r[0]), r[0]] as const)));
  p.close();

  const linkRows = links.map((i, k) => ({ name: ids.get(i)!, s: state[k] }));
  const patterns = new Map<string, number[]>();
  for (const r of sec.PATTERNS ?? []) patterns.set(r[0], [...(patterns.get(r[0]) ?? []), ...r.slice(1).map(Number)]);
  const cv = new Set((sec.PIPES ?? []).filter((r) => r[r.length - 1].toUpperCase() === "CV").map((r) => r[0]));
  const varies = linkRows.filter((l) => new Set(l.s).size > 1);
  const closed = linkRows.filter((l) => l.s.every((v) => v === 0)).map((l) => l.name);
  const moving = new Set([...varies.map((l) => l.name), ...closed]);
  const changing = varies.filter((l) => !cv.has(l.name));

  const rows: Record<string, Rows> = Object.fromEntries(KEEP.map((k) => [k, (sec[k] ?? []).map((r) => [...r])]));
  rows.TITLE = [["Blind Leak state-locked copy of an EPANET network."],
    ["Tank levels and pump states follow a recorded normal day."]];
  tankIds.forEach((name, k) => rows.RESERVOIRS.push([name, "1", `BLT${k + 1}`]));
  rows.PATTERNS = [...patterns].flatMap(([name, v]) => pattern(name,
    Array.from({ length: hours + 1 }, (_, h) => v[Math.floor((h * HOUR + start) / step) % v.length])));
  heads.forEach((h, k) => rows.PATTERNS.push(...pattern(`BLT${k + 1}`, h)));
  rows.STATUS = [...rows.STATUS.filter((r) => !moving.has(r[0])),
    ...closed.filter((n) => !cv.has(n)).map((n) => [n, "CLOSED"]),
    ...changing.map((l) => [l.name, l.s[0] ? "OPEN" : "CLOSED"])];
  rows.CONTROLS = changing.flatMap((l) => range(hours).filter((h) => l.s[h] !== l.s[h - 1])
    .map((h) => ["LINK", l.name, l.s[h] ? "OPEN" : "CLOSED", "AT", "TIME", String(h)]));
  rows.TIMES = [["Duration", `${hours}:00`], ["Hydraulic Timestep 1:00"], ["Pattern Timestep 1:00"],
    ["Pattern Start 0:00"], ["Report Timestep 1:00"]];
  const drop = new Set(["QUALITY", "MAP", "HYDRAULICS", "SEGMENTS"]);
  rows.OPTIONS = rows.OPTIONS.filter((r) => !drop.has(r[0].toUpperCase()));
  return KEEP.map((k) => `[${k}]\n${rows[k].map((r) => r.join(" ") + "\n").join("")}`).join("\n") + "\n[END]\n";
}
