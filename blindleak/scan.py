"""Simulate a grid of leaks and a set of leak-free noisy days, and keep what each sensor would read.

Pressure drops are stored as whole millimetres. The browser reads the same integers, so
Python and the web page make exactly the same alarm decisions.
"""
from __future__ import annotations

import heapq
import json
import math
import tempfile
from pathlib import Path

import numpy as np

from .engine import Network
from .lock import lock, sections

STEPS = 40            # leak sizes tried at each junction
CAP_SHARE = 0.15      # largest leak tried, as a share of mean network flow
NOISE_DAYS = 500
NOISE_NETWORK_SD = 0.03   # every customer up or down together, one draw per day
NOISE_JUNCTION_SD = 0.10  # each junction, each hour, independently
SEED = 2026
SENSORS = 4


def two_figures(x: float) -> float:
    unit = 10.0 ** (math.floor(math.log10(x)) - 1)
    return math.floor(x / unit + 0.5) * unit


def geometry(inp: str | Path) -> dict:
    """Node positions and links for the map, straight from the original file."""
    sec = sections(Path(inp).read_text(errors="replace"))
    xy = {r[0]: (float(r[1]), float(r[2])) for r in sec.get("COORDINATES", [])}
    kind = {r[0]: k for k, s in (("junction", "JUNCTIONS"), ("reservoir", "RESERVOIRS"), ("tank", "TANKS"))
            for r in sec.get(s, [])}
    links = [[r[0], r[1], r[2], k, float(r[3]) if k == "pipe" else 0.0]
             for k, s in (("pipe", "PIPES"), ("pump", "PUMPS"), ("valve", "VALVES")) for r in sec.get(s, [])]
    return {"nodes": [[i, k, *xy.get(i, (0.0, 0.0))] for i, k in kind.items()], "links": links}


def even_layout(geo: dict, candidates: list[str], k: int) -> list[str]:
    """Spread sensors evenly by pipe length: the most central position first, then always the
    position farthest from every sensor already placed. Fixed before any result was seen."""
    near: dict[str, list[tuple[str, float]]] = {n[0]: [] for n in geo["nodes"]}
    for _, a, b, _, length in geo["links"]:
        near[a].append((b, length))
        near[b].append((a, length))

    def distances(start: str) -> list[float]:
        best, heap = {start: 0.0}, [(0.0, start)]
        while heap:
            d, u = heapq.heappop(heap)
            if d > best[u]:
                continue
            for v, w in near[u]:
                if d + w < best.get(v, math.inf):
                    best[v] = d + w
                    heapq.heappush(heap, (d + w, v))
        return [best.get(c, 1e12) for c in candidates]

    m = np.array([distances(c) for c in candidates])
    chosen = [int(m.max(1).argmin())]
    while len(chosen) < min(k, len(candidates)):
        chosen.append(int(m[chosen].min(0).argmax()))
    return [candidates[i] for i in chosen]


def scan(inp: str | Path, steps: int = STEPS, noise_days: int = NOISE_DAYS, hours: int = 24,
         progress=lambda done, total: None) -> dict:
    """Everything the search needs, as a JSON-ready dictionary."""
    text = lock(inp, hours)
    with tempfile.TemporaryDirectory(prefix="blindleak-") as tmp:
        path = Path(tmp) / "locked.inp"
        path.write_text(text)
        with Network(path, hours) as net:
            base = net.run()
            with Network(inp, hours) as source:
                original = source.run()
            # How far the locked copy strays from the original model on a normal day
            lock_error = float(np.abs(base.pressure - original.pressure).max())
            flow = float(np.maximum(base.demand, 0).sum(1).mean())
            cap = two_figures(flow * CAP_SHARE)
            sizes = [round(cap * (s + 1) / steps, 6) for s in range(steps)]
            # A junction already at or below zero pressure on a normal day (such as a pump inlet)
            # cannot leak outwards and is not a useful place for a pressure sensor.
            use = [j for j in range(len(net.junctions)) if base.pressure[:, j].min() > 0]
            drop, leak, coeff, bad = [], [], [], []
            for n, j in enumerate(use):
                progress(n, len(use))
                for table in (drop, leak, coeff, bad):
                    table.append([])
                for size in sizes:
                    c = float(f"{net.coefficient(size, base.pressure[:, j].mean()):.6f}")
                    r = net.run((j, c))
                    drop[-1].append(np.rint((base.pressure - r.pressure)[:, use].max(0) * 1000).astype(int).tolist())
                    leak[-1].append(round(float((r.demand - base.demand)[:, j].mean()), 3))
                    coeff[-1].append(c)
                    # A leak that empties the network is not a quiet leak
                    bad[-1].append(int(r.warned or (r.pressure[:, use] <= 0).any()))
            rng = np.random.default_rng(SEED)
            noise, inflow = [], []
            for _ in range(noise_days):
                f = rng.normal(1, NOISE_NETWORK_SD) * (1 + rng.normal(0, NOISE_JUNCTION_SD, base.demand.shape))
                r = net.run(demand_factor=np.maximum(f, 0))
                noise.append(np.rint((base.pressure - r.pressure)[:, use].max(0) * 1000).astype(int).tolist())
                inflow.append(round(float(np.maximum(r.demand, 0).sum(1).mean()) - flow, 3))
            ids = [net.junctions[j] for j in use]
            geo = geometry(inp)
            return {
                "hours": hours, "lockError": round(lock_error, 4), "flow": round(flow, 3), "cap": cap, "sizes": sizes, "junctions": ids,
                "excluded": [i for i in net.junctions if i not in set(ids)],
                "pressure": [round(float(p), 2) for p in base.pressure[:, use].mean(0)],
                "even": even_layout(geo, ids, SENSORS), "geometry": geo, "locked": text,
                "drop": drop, "leak": leak, "coeff": coeff, "bad": bad,
                "noise": noise, "noiseInflow": inflow,
            }


def leaking_inp(locked: str, junction: str, coeff: float) -> str:
    """The locked model with one leak, written as an EPANET emitter."""
    sec = sections(locked)
    own = sum(float(r[1]) for r in sec.get("EMITTERS", []) if r[0] == junction)
    kept = "".join(" ".join(r) + "\n" for r in sec.get("EMITTERS", []) if r[0] != junction)
    head, rest = locked.split("[EMITTERS]\n", 1)
    rest = rest[rest.index("["):]
    return f"{head}[EMITTERS]\n{kept}{junction} {own + coeff:.6f}\n\n{rest}"


def save(data: dict, path: str | Path):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    Path(path).write_text(json.dumps(data, separators=(",", ":")))
