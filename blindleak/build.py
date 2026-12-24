"""Recompute every saved number the web page shows: python -m blindleak.build

Add --reuse-scan to redo only the search on the saved simulations."""
from __future__ import annotations

import json
import sys
import tempfile
import time
from pathlib import Path

import numpy as np

from .engine import Network
from .scan import SENSORS, leaking_inp, save, scan
from .search import Audit

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "web" / "public" / "data"
THRESHOLDS = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0]
DEFAULT = 1.0
NETWORKS = {"net3": "Net3", "net1": "Net1"}


def verify(data: dict, sensors: list[str], junction: str, size: int, threshold: float) -> dict:
    """Rerun one hidden leak from a freshly written file, then bisect for its exact limit."""
    with tempfile.TemporaryDirectory(prefix="blindleak-") as tmp:
        normal, leaking = Path(tmp) / "normal.inp", Path(tmp) / "leak.inp"
        j = data["junctions"].index(junction)
        normal.write_text(data["locked"])
        leaking.write_text(leaking_inp(data["locked"], junction, data["coeff"][j][size]))
        with Network(normal) as a, Network(leaking) as b:
            base, bad = a.run(), b.run()
            at = [a.junctions.index(s) for s in sensors]
            here = a.junctions.index(junction)
            fresh = (base.pressure - bad.pressure)[:, at].max(0)

            def hidden(nominal):
                r = a.run((here, a.coefficient(nominal, base.pressure[:, here].mean())))
                quiet = not r.warned and not (r.pressure[:, [a.junctions.index(i) for i in data["junctions"]]] <= 0).any()
                ok = bool(((base.pressure - r.pressure)[:, at].max(0) < threshold).all())
                return ok, quiet, float((r.demand - base.demand)[:, here].mean())

            # Look past the cap when the grid ran out before the sensors noticed
            lo, hi = data["sizes"][size], data["sizes"][size] + data["sizes"][0]
            while all(hidden(hi)[:2]) and hi < 5 * data["cap"]:
                lo, hi = hi, hi * 1.25
            for _ in range(20):
                mid = (lo + hi) / 2
                lo, hi = (mid, hi) if all(hidden(mid)[:2]) else (lo, mid)
            ends = "a sensor reaches the threshold" if not hidden(hi)[0] else "pressure fails somewhere"
            return {
                "junction": junction, "size": size, "nominal": data["sizes"][size],
                "leak": round(float((bad.demand - base.demand)[:, here].mean()), 3),
                "drops": {s: round(float(d), 4) for s, d in zip(sensors, fresh)},
                "exactLimit": round(hidden(lo)[2], 2), "limitEndsWhen": ends,
            }


def results(data: dict) -> dict:
    k = min(SENSORS, len(data["junctions"]) - 1)
    start = data["even"][:k]
    table = []
    for th in THRESHOLDS:
        a = Audit(data, th)
        s = a.index(start)
        row = {"threshold": th, "allowed": len(a.allowed), "unseen": [a.ids[j] for j in a.unseen],
               "start": vars(a.describe(s)), "moved": None, "greedy": None, "best": None, "random": None}
        for objective, key in (("average", "moved"), ("worst", "movedForWorst")):
            m = a.move_one(s, objective)
            row[key] = None if m is None else {
                "from": a.ids[m[0]], "to": a.ids[m[1]], **vars(a.describe([m[1] if p == m[0] else p for p in s]))}
        if len(a.allowed) >= k:
            row["greedy"] = vars(a.describe(a.greedy(k)))
            r = a.random(k)
            row["random"] = {"draws": len(r), "median": round(float(np.median(r)), 3),
                             "p05": round(float(np.quantile(r, .05)), 3), "p95": round(float(np.quantile(r, .95)), 3)}
            full = a.exhaustive(k)
            if full:
                row["best"] = {**vars(a.describe(full[0])), "tried": full[1]}
        table.append(row)
    a = Audit(data, DEFAULT)
    s = a.index(start)
    d = a.describe(s)
    size = int(a.largest(a.combined(s))[a.ids.index(d.worst_at)])
    return {"defaultThreshold": DEFAULT, "start": start, "table": table,
            "headline": verify(data, start, d.worst_at, size, DEFAULT)}


def main():
    reuse = "--reuse-scan" in sys.argv
    for key in [a for a in sys.argv[1:] if a in NETWORKS] or NETWORKS:
        t = time.time()
        if reuse:
            data = json.loads((OUT / f"{key}.json").read_text())
        else:
            data = scan(ROOT / "networks" / f"{NETWORKS[key]}.inp")
            data["name"] = NETWORKS[key]
            save(data, OUT / f"{key}.json")
        out = results(data)
        save(out, OUT / f"{key}.results.json")
        h = out["headline"]
        coeff = data["coeff"][data["junctions"].index(h["junction"])][h["size"]]
        (ROOT / "examples").mkdir(exist_ok=True)
        (ROOT / "examples" / f"{key}-normal.inp").write_text(data["locked"])
        (ROOT / "examples" / f"{key}-hidden-leak.inp").write_text(leaking_inp(data["locked"], h["junction"], coeff))
        print(f"{key}: {len(data['junctions'])} junctions x {len(data['sizes'])} sizes in {time.time() - t:.0f} s")
        for r in out["table"]:
            f = lambda x: "-" if not x else f"{x['average']:.1f}"
            print(f"  {r['threshold']:.2f} m  allowed {r['allowed']:3d}  unseen {len(r['unseen']):2d}  average hidden L/s:"
                  f" even {f(r['start'])}  one move {f(r['moved'])}  greedy {f(r['greedy'])}  best {f(r['best'])}"
                  f"  random {r['random']['median'] if r['random'] else '-'}  | worst {r['start']['worst']}"
                  f" -> {r['moved'] and r['moved']['worst']}")
        print("  headline", out["headline"])


if __name__ == "__main__":
    main()
