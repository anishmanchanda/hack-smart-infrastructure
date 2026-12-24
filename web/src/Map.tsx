import { useMemo } from "react";
import type { Geometry } from "./types";

export type Shade = { value: number; label: string }; // value 0..1

interface Props {
  geometry: Geometry;
  sensors: string[];
  alarmed: Set<string>;
  leak: string | null;
  shade: Map<string, Shade> | null;
  ramp: "hidden" | "drop";
  picked: string | null;
  unseen: Set<string>;
  onPick(id: string): void;
  usable: Set<string>;
}

const W = 1000, PAD = 46;
const RAMPS = { hidden: [[221, 228, 226], [200, 68, 27]], drop: [[221, 228, 226], [18, 84, 130]] };
export function colour(ramp: keyof typeof RAMPS, v: number) {
  const [a, b] = RAMPS[ramp], t = Math.max(0, Math.min(1, v));
  return `rgb(${a.map((c, i) => Math.round(c + (b[i] - c) * t)).join(" ")})`;
}

export default function NetworkMap(p: Props) {
  const { at, height } = useMemo(() => {
    const xs = p.geometry.nodes.map((n) => n[2]), ys = p.geometry.nodes.map((n) => n[3]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const scale = Math.min((W - 2 * PAD) / (x1 - x0 || 1), (660 - 2 * PAD) / (y1 - y0 || 1));
    const left = (W - (x1 - x0) * scale) / 2;
    return {
      at: new Map(p.geometry.nodes.map((n) => [n[0], [left + (n[2] - x0) * scale, PAD + (y1 - n[3]) * scale] as const])),
      height: (y1 - y0) * scale + 2 * PAD,
    };
  }, [p.geometry]);
  const r = p.geometry.nodes.length > 150 ? 5 : 8;
  // A sensor's label goes to the left when a tank or reservoir label is already above it
  const crowded = (x: number, y: number) => p.geometry.nodes.some(([id, kind]) => {
    const [sx, sy] = at.get(id)!;
    return kind !== "junction" && Math.abs(sx - x) < 45 && Math.abs(sy - y) < 32;
  });
  // Draw what matters last, so it stays on top
  const order = (id: string) => (id === p.leak ? 2 : p.sensors.includes(id) ? 1 : 0);
  const nodes = [...p.geometry.nodes].sort((a, b) => order(a[0]) - order(b[0]));

  return (
    <svg viewBox={`0 0 ${W} ${height}`} className="map" preserveAspectRatio="xMidYMin meet" role="group" aria-label="Map of the water network">
      {p.geometry.links.map(([id, a, b, kind]) => {
        const [x1, y1] = at.get(a)!, [x2, y2] = at.get(b)!;
        return (
          <g key={id} className={`link ${kind}`}>
            <line x1={x1} y1={y1} x2={x2} y2={y2} />
            {kind !== "pipe" && <rect x={(x1 + x2) / 2 - 5} y={(y1 + y2) / 2 - 5} width="10" height="10"><title>{kind} {id}</title></rect>}
          </g>
        );
      })}
      {nodes.map(([id, kind]) => {
        const [x, y] = at.get(id)!;
        if (kind !== "junction") {
          return (
            <g key={id} className="source" transform={`translate(${x} ${y})`}>
              {kind === "tank" ? <rect x="-11" y="-13" width="22" height="20" /> : <path d="M-15-9h30L9 9H-9z" />}
              <text y={-18}>{kind === "tank" ? `Tank ${id}` : id}</text>
            </g>
          );
        }
        const s = p.shade?.get(id), sensor = p.sensors.includes(id), leak = id === p.leak, ok = p.usable.has(id);
        return (
          <g key={id} transform={`translate(${x} ${y})`} tabIndex={ok ? 0 : -1} role="button" aria-disabled={!ok}
            aria-label={`Junction ${id}${sensor ? ", sensor" : ""}${leak ? ", leak" : ""}${s ? `, ${s.label}` : ""}`}
            className={`node${id === p.picked ? " picked" : ""}${ok ? "" : " unusable"}`}
            onClick={() => ok && p.onPick(id)}
            onKeyDown={(e) => { if (ok && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); p.onPick(id); } }}>
            <title>{`Junction ${id}${s ? `: ${s.label}` : ""}${p.unseen.has(id) ? " (no allowed sensor position catches the largest leak here)" : ""}`}</title>
            <circle r={r + 8} className="hit" />
            {leak && <><circle r="30" className="ripple" /><circle r="21" className="leak-ring" /></>}
            <circle r={r} className="dot" style={{ fill: s ? colour(p.ramp, s.value) : undefined }} />
            {leak && <path className="drop-mark" d="M0-13C6-4 9-1 9 4A9 9 0 0 1-9 4C-9-1-6-4 0-13z" />}
            {sensor && (
              <g className={`sensor${p.alarmed.has(id) ? " alarm" : ""}`}>
                {leak ? <rect x="-15" y="-15" width="30" height="30" className="hollow" /> : <rect x="-11" y="-11" width="22" height="22" />}
                {crowded(x, y) ? <text x={-17} y={6} className="beside">{id}</text> : <text y={-19}>{id}</text>}
              </g>
            )}
            {leak && !sensor && <text y={crowded(x, y) ? 56 : -34} className="leak-text">Leak at {id}</text>}
          </g>
        );
      })}
    </svg>
  );
}
