"""Simulate a grid of leaks and a set of leak-free noisy days, and keep what each sensor would read.

Pressure drops are stored as whole millimetres. The browser reads the same integers, so
Python and the web page make exactly the same alarm decisions.
"""
from __future__ import annotations

import heapq
import json
import math
import os
import pickle
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

from .engine import Network
from .lock import lock, sections

STEPS = 60            # leak sizes tried at each junction, each a fixed ratio above the last
SMALLEST_SHARE = 0.01 # smallest leak tried, as a share of mean network flow
CAP_SHARE = 1.5       # largest leak tried by default: more water than every customer uses together
NOISE_DAYS = 500
NOISE_NETWORK_SD = 0.03   # every customer up or down together, one draw per day
NOISE_JUNCTION_SD = 0.10  # each junction, each hour, independently
SENSOR_SD = 0.1           # metres, measurement error of each hourly pressure reading
SEED = 2026
SENSORS = 4
QUIET_AT, QUIET_SHARE = 1.0, 0.01  # a sensible starting position: false alarms on at most 1% of days at 1 m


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
    position farthest from every sensor already placed."""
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


def by_the_source(geo: dict) -> set[str]:
    """Junctions joined directly to a tank or reservoir. Their pressure follows the water level
    there, so a sensor on one hardly reacts to a leak."""
    fixed_head = {n[0] for n in geo["nodes"] if n[1] != "junction"}
    return {x for _, a, b, *_ in geo["links"] for x in (a, b) if a in fixed_head or b in fixed_head}


def starting_layout(geo: dict, positions: list[str], noise, k: int = SENSORS) -> list[str]:
    """Four sensors spread evenly over positions that are quiet on normal days and not beside a tank."""
    false = (np.asarray(noise) >= QUIET_AT * 1000).mean(0)
    beside = by_the_source(geo)
    good = [p for p, f in zip(positions, false) if f <= QUIET_SHARE and p not in beside]
    return even_layout(geo, good if len(good) >= k else positions, k)


def leak_sizes(flow: float, steps: int, largest: float = CAP_SHARE) -> list[float]:
    low, high = flow * SMALLEST_SHARE, two_figures(flow * largest)
    return [float(f"{low * (high / low) ** (s / (steps - 1)):.4g}") for s in range(steps)]


def _leaks(job) -> list[tuple]:
    """Every leak size at some junctions. Runs in its own process."""
    path, hours, junctions, use, at, sizes = job
    rows = []
    with Network(path, hours) as net:
        base = net.run()
        for j in junctions:
            drop, leak, coeff, bad = [], [], [], []
            for size in sizes:
                c = float(f"{net.coefficient(size, base.pressure[:, j].mean()):.6f}")
                r = net.run((j, c))
                drop.append(np.rint((base.pressure - r.pressure)[:, at].max(0) * 1000).astype(int).tolist())
                leak.append(round(float((r.demand - base.demand)[:, j].mean()), 3))
                coeff.append(c)
                # A leak that empties the network is not a quiet leak
                bad.append(int(r.warned or (r.pressure[:, use] <= 0).any()))
            rows.append((drop, leak, coeff, bad))
    return rows


def _noise(job) -> tuple[list, list]:
    """Leak-free days with varying demand and imperfect sensors, one seed per day."""
    path, hours, days, at = job
    noise, inflow = [], []
    with Network(path, hours) as net:
        base = net.run()
        flow = np.maximum(base.demand, 0).sum(1).mean()
        for day in days:
            r, error = noisy_day(net, base, day, len(at))
            noise.append(np.rint(((base.pressure - r.pressure)[:, at] + error).max(0) * 1000).astype(int).tolist())
            inflow.append(round(float(np.maximum(r.demand, 0).sum(1).mean() - flow), 3))
    return noise, inflow


def noisy_day(net: Network, base, day: int, sensors: int, leak=None):
    rng = np.random.default_rng([SEED, day])
    f = rng.normal(1, NOISE_NETWORK_SD) * (1 + rng.normal(0, NOISE_JUNCTION_SD, base.demand.shape))
    return net.run(leak, demand_factor=np.maximum(f, 0)), rng.normal(0, SENSOR_SD, (len(base.demand), sensors))


def spread(jobs: list, workers: int) -> list:
    """Run (function, argument) jobs in separate Python processes, results in order. EPANET keeps
    global state, so threads cannot share it."""
    if workers <= 1:
        return [f(a) for f, a in jobs]
    env = {**os.environ, "PYTHONPATH": str(Path(__file__).resolve().parent.parent)}

    def one(job):
        p = subprocess.run([sys.executable, "-c", "from blindleak.scan import _serve; _serve()"],
                           input=pickle.dumps(job), stdout=subprocess.PIPE, env=env, check=True)
        return pickle.loads(p.stdout)
    with ThreadPoolExecutor(workers) as pool:
        return list(pool.map(one, jobs))


def _serve():
    f, a = pickle.loads(sys.stdin.buffer.read())
    answer = pickle.dumps(f(a))
    sys.stdout.buffer.write(answer)


def scan(inp: str | Path, steps: int = STEPS, noise_days: int = NOISE_DAYS, hours: int = 24,
         positions: int | None = None, tanks: str = "held", workers: int = 4,
         largest: float = CAP_SHARE) -> dict:
    """Everything the search needs, as a JSON-ready dictionary.

    `positions` limits a large network to that many candidate sensor positions, spread evenly.
    Leaks are still tried at every junction. `tanks` is explained in lock.py.
    """
    text = lock(inp, hours, tanks) if tanks != "free" else Path(inp).read_text(errors="replace")
    with tempfile.TemporaryDirectory(prefix="blindleak-") as tmp:
        path = Path(tmp) / "locked.inp"
        path.write_text(text)
        with Network(path, hours) as net, Network(inp, hours) as source:
            base, original = net.run(), source.run()
            names = net.junctions
        # How far the locked copy strays from the original model on a normal day
        lock_error = float(np.abs(base.pressure - original.pressure).max())
        flow = float(np.maximum(base.demand, 0).sum(1).mean())
        sizes = leak_sizes(flow, steps, largest)
        # A junction already at or below zero pressure on a normal day (such as a pump inlet)
        # cannot leak outwards and is not a useful place for a pressure sensor.
        use = [j for j in range(len(names)) if base.pressure[:, j].min() > 0]
        ids, geo = [names[j] for j in use], geometry(inp)
        chosen = ids if positions is None or positions >= len(ids) else \
            even_layout(geo, [i for i in ids if i not in by_the_source(geo)], positions)
        at = [names.index(i) for i in chosen]
        days = np.array_split(np.arange(noise_days), workers)
        blocks = [b.tolist() for b in np.array_split(use, min(len(use), 3 * workers))]
        done = spread([(_noise, (path, hours, d.tolist(), at)) for d in days]
                      + [(_leaks, (path, hours, b, use, at, sizes)) for b in blocks], workers if len(use) > 20 else 1)
        noise, inflow = (sum(part, []) for part in zip(*done[:len(days)]))
        rows = sum(done[len(days):], [])
    drop, leak, coeff, bad = (list(t) for t in zip(*rows))
    data = {
        "hours": hours, "lockError": round(lock_error, 4), "flow": round(flow, 3), "cap": sizes[-1], "sizes": sizes,
        "junctions": ids, "excluded": [i for i in names if i not in set(ids)],
        "pressure": [round(float(p), 2) for p in base.pressure[:, use].mean(0)],
        "even": starting_layout(geo, chosen, noise), "geometry": geo, "locked": text,
        "drop": drop, "leak": leak, "coeff": coeff, "bad": bad, "noise": noise, "noiseInflow": inflow,
    }
    if len(chosen) < len(ids):
        data["positions"] = chosen
    return data


def bisect_limits(job) -> list[float]:
    """Bisect the true largest hidden leak at each junction for one layout, in L/s."""
    locked, ids, sensors, threshold, todo = job
    out = []
    with tempfile.TemporaryDirectory(prefix="blindleak-") as tmp:
        path = Path(tmp) / "normal.inp"
        path.write_text(locked)
        with Network(path) as net:
            base = net.run()
            at, use = [net.junctions.index(s) for s in sensors], [net.junctions.index(i) for i in ids]
            for junction, lo, hi in todo:
                j, flow = net.junctions.index(junction), 0.0
                mean = base.pressure[:, j].mean()
                for n in range(8):
                    mid = lo if n == 0 and lo else (lo + hi) / 2  # start from the size the scan found hidden
                    r = net.run((j, net.coefficient(mid, mean)))
                    drop = (base.pressure - r.pressure)[:, at].max()
                    if drop < threshold and not r.warned and not (r.pressure[:, use] <= 0).any():
                        lo, flow = mid, float((r.demand - base.demand)[:, j].mean())
                    else:
                        hi = mid
                out.append(flow)
    return out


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
