// Reading and editing EPANET .inp text. No solver here, so the page can load it cheaply.
export const KEEP = ["TITLE", "JUNCTIONS", "RESERVOIRS", "PIPES", "PUMPS", "VALVES", "DEMANDS", "EMITTERS",
  "CURVES", "PATTERNS", "STATUS", "CONTROLS", "TIMES", "OPTIONS", "COORDINATES", "VERTICES"];
export type Rows = string[][];

export function sections(text: string): Record<string, Rows> {
  const out: Record<string, Rows> = {};
  let name = "";
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.split(";")[0].trim();
    if (!line) continue;
    if (line.startsWith("[")) {
      name = line.replace(/^[[\]]+|[[\]]+$/g, "").toUpperCase();
      name = [...KEEP, "TANKS"].find((k) => k.startsWith(name.slice(0, 4))) ?? name;
      if (name === "END") break;
      out[name] ??= [];
    } else (out[name] ??= []).push(line.split(/\s+/));
  }
  return out;
}

/** The locked model with one leak, written as an EPANET emitter. */
export function leakingInp(locked: string, junction: string, coeff: number): string {
  const emitters = sections(locked).EMITTERS ?? [];
  const own = emitters.filter((r) => r[0] === junction).reduce((s, r) => s + Number(r[1]), 0);
  const kept = emitters.filter((r) => r[0] !== junction).map((r) => r.join(" ") + "\n").join("");
  const mark = "[EMITTERS]\n", at = locked.indexOf(mark) + mark.length;
  const rest = locked.slice(at);
  return `${locked.slice(0, at)}${kept}${junction} ${(own + coeff).toFixed(6)}\n\n${rest.slice(rest.indexOf("["))}`;
}
