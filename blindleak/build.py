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
from .scan import NOISE_DAYS, SENSORS, bisect_limits, even_layout, leaking_inp, noisy_day, save, scan, spread
from .search import Audit, options

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "web" / "public" / "data"
THRESHOLDS = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0]
DEFAULT = 1.0
NETWORKS = {"net3": "Net3", "ky4": "ky4", "net1": "Net1"}
SCAN = {"ky4": {"steps": 40, "positions": 60, "largest": 5}}  # 959 junctions: coarser sizes, 60 candidate positions
RANDOM_STARTS = 200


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


def exact(data: dict, layouts: list[list[str]], threshold: float = DEFAULT) -> list[dict]:
    """Average and worst with every junction bisected to its true limit instead of read off the size grid."""
    a = Audit(data, threshold)
    sizes, jobs, where = data["sizes"], [], []
    for n, sensors in enumerate(layouts):
        k = a.largest(a.combined(a.index(sensors)))
        # Junctions that hide the largest leak tried have no upper bracket; keep the scan's value
        todo = [(i, sizes[s] if s >= 0 else 0.0, sizes[s + 1]) for i, s in zip(a.ids, k) if s < len(sizes) - 1]
        for part in np.array_split(np.arange(len(todo)), 4):
            jobs.append((bisect_limits, (data["locked"], a.ids, sensors, threshold, [todo[i] for i in part])))
            where.append((n, [todo[i][0] for i in part]))
    flows = [dict(zip(a.ids, a.flows(a.combined(a.index(s))))) for s in layouts]
    for (n, ids), found in zip(where, spread(jobs, 4)):
        flows[n].update(zip(ids, found))
    out = []
    for sensors, f in zip(layouts, flows):
        seen = {a.ids[j]: f[a.ids[j]] for j in a.seen} or f
        top = max(seen, key=seen.get)
        out.append({"sensors": sensors, "average": round(float(np.mean(list(f.values()))), 2),
                    "worst": round(float(seen[top]), 2), "worst_at": top})
    return out


def replace(layout: list[str], move: dict | None) -> list[str]:
    return layout if move is None else [move["to"] if s == move["from"] else s for s in layout]


def headline_on_noisy_days(data: dict, sensors: list[str], h: dict, threshold: float) -> dict:
    """How the headline leak fares on noisy days: how often it trips an alarm after all, and the
    largest size tried at that junction that is still missed on half, and on 9 in 10, of those days."""
    row = data["coeff"][data["junctions"].index(h["junction"])]
    days = NOISE_DAYS if len(data["junctions"]) < 400 else 100
    with tempfile.TemporaryDirectory(prefix="blindleak-") as tmp:
        path = Path(tmp) / "normal.inp"
        path.write_text(data["locked"])
        with Network(path) as net:
            base = net.run()
            j, at = net.junctions.index(h["junction"]), [net.junctions.index(s) for s in sensors]
            known: dict[int, float] = {}

            def alarms(size: int) -> float:
                if size not in known:
                    hits = 0
                    for day in range(days):
                        r, error = noisy_day(net, base, day, len(at), (j, row[size]))
                        hits += bool(((base.pressure - r.pressure)[:, at] + error).max() >= threshold)
                    known[size] = hits / days
                return known[size]

            def missed(share: float) -> float:
                lo, hi = -1, h["size"] + 1  # the same days are used for every size
                while hi - lo > 1:
                    mid = (lo + hi) // 2
                    lo, hi = (mid, hi) if 1 - alarms(mid) >= share else (lo, mid)
                return 0.0 if lo < 0 else data["leak"][data["junctions"].index(h["junction"])][lo]
            return {"noisyAlarm": round(alarms(h["size"]), 4), "noisyDays": days,
                    "missedHalf": missed(0.5), "missedMost": missed(0.9)}


def starting_points(data: dict, draws: int, threshold: float = DEFAULT) -> dict:
    """How much one move gains from many random starting layouts, so the result does not rest on one."""
    a = Audit(data, threshold)
    k = min(SENSORS, len(a.positions) - 1)
    if len(a.allowed) <= k:
        return {}
    rng = np.random.default_rng(11)
    cut, worst_cut = [], []
    for _ in range(draws):
        s = [int(c) for c in rng.choice(a.allowed, k, replace=False)]
        for objective, store in (("average", cut), ("worst", worst_cut)):
            m = a.move_one(s, objective)
            before = a.score(s, objective)[0]
            after = before if m is None else a.score([m[1] if p == m[0] else p for p in s], objective)[0]
            store.append(1 - after / before if before else 0.0)
    q = lambda x: {f"p{p:02d}": round(float(np.quantile(x, p / 100)), 4) for p in (5, 50, 95)}
    return {"draws": draws, "averageCut": q(cut), "worstCut": q(worst_cut),
            "noGain": round(float(np.mean(np.array(cut) <= 0)), 4)}


def tank_assumption(key: str, held: dict, sensors: list[str], leak_at: str) -> list[dict]:
    """The same sensors under three treatments of tanks and pumps. Each gets the lowest threshold
    that keeps its own false alarms at or below 1%, so the treatments compete on equal terms."""
    rows = []
    for mode in ("held", "float", "free") if key == "net3" else ("held", "float"):
        data = held if mode == "held" else scan(ROOT / "networks" / f"{NETWORKS[key]}.inp", tanks=mode, **SCAN.get(key, {}))
        for th in np.arange(0.25, 40, 0.25):
            a = Audit(data, float(th))
            d = a.describe(a.index(sensors))
            if d.false_alarms <= 0.01:
                break
        m = a.move_one(a.index(sensors))
        at_1m = Audit(data, DEFAULT)
        rows.append({"mode": mode, "threshold": float(th), **vars(d),
                     "atHeadline": float(a.flows(a.combined(a.index(sensors)))[a.ids.index(leak_at)]),
                     "movedAverage": d.average if m is None else a.describe(
                         [m[1] if p == m[0] else p for p in a.index(sensors)]).average,
                     "falseAlarmsAtDefault": at_1m.describe(at_1m.index(sensors)).false_alarms})
    return rows


def results(data: dict) -> dict:
    k = min(SENSORS, len(data.get("positions") or data["junctions"]) - 1)
    start = data["even"][:k]
    table = []
    for th in THRESHOLDS:
        a = Audit(data, th)
        s = a.index(start)
        row = {"threshold": th, "allowed": len(a.allowed), "unseen": [a.ids[j] for j in a.unseen],
               "everywhere": vars(a.describe(a.allowed)) if a.allowed else None,
               "start": vars(a.describe(s)), "moved": None, "greedy": None, "best": None, "random": None}
        for objective, key in (("average", "moved"), ("worst", "movedForWorst")):
            m = a.move_one(s, objective)
            row[key] = None if m is None else {
                "from": a.positions[m[0]], "to": a.positions[m[1]], **vars(a.describe([m[1] if p == m[0] else p for p in s]))}
        if len(a.allowed) >= k:
            row["greedy"] = vars(a.describe(a.greedy(k)))
            r = a.random(k)
            row["random"] = {"draws": len(r), "median": round(float(np.median(r)), 3),
                             "p05": round(float(np.quantile(r, .05)), 3), "p95": round(float(np.quantile(r, .95)), 3)}
            full = a.exhaustive(k)
            if full:
                row["best"] = {**vars(a.describe(full[0])), "tried": full[1]}
        table.append(row)
    naive = even_layout(data["geometry"], data.get("positions") or data["junctions"], k)
    a = Audit(data, DEFAULT)
    m = a.move_one(a.index(naive))
    return {"defaultThreshold": DEFAULT, "start": start, "table": table, "options": options(data, start, DEFAULT),
            "randomStarts": starting_points(data, RANDOM_STARTS if len(data["junctions"]) < 400 else 50),
            # The layout an earlier version started from: even spacing with no check for tanks or noise
            "naive": {**vars(a.describe(a.index(naive))), "moved": m and vars(a.describe(
                [m[1] if p == m[0] else p for p in a.index(naive)]))}}


def checks(key: str, data: dict, res: dict) -> dict:
    """Results that need fresh simulations, not just the saved scan."""
    a, start = Audit(data, DEFAULT), res["start"]
    s = a.index(start)
    d = a.describe(s)
    size = int(a.largest(a.combined(s))[a.ids.index(d.worst_at)])
    row = next(r for r in res["table"] if r["threshold"] == DEFAULT)
    h = verify(data, start, d.worst_at, size, DEFAULT)
    h |= headline_on_noisy_days(data, start, h, DEFAULT)
    layouts = [start, replace(start, row["moved"]), replace(start, row["movedForWorst"])]
    out = {"headline": h, "exact": dict(zip(("start", "moved", "movedForWorst"), exact(data, layouts)))}
    if key != "net1":
        out["tanks"] = tank_assumption(key, data, start, d.worst_at)
    if key == "net3":
        out["naiveExact"] = exact(data, [res["naive"]["sensors"]])[0]
    return out


def main():
    reuse = "--reuse-scan" in sys.argv
    for key in [a for a in sys.argv[1:] if a in NETWORKS] or NETWORKS:
        t = time.time()
        if reuse:
            data = json.loads((OUT / f"{key}.json").read_text())
        else:
            data = scan(ROOT / "networks" / f"{NETWORKS[key]}.inp", **SCAN.get(key, {}))
            data["name"] = NETWORKS[key]
            save(data, OUT / f"{key}.json")
        out = results(data)
        out |= checks(key, data, out)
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
        for k in ("headline", "exact", "naive", "naiveExact", "tanks", "options", "randomStarts"):
            print(f"  {k}: {json.dumps(out.get(k))}")


if __name__ == "__main__":
    main()
