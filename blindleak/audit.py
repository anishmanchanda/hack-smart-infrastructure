"""Audit your own network: python -m blindleak.audit model.inp --sensors 123 601 219 40

Prints the largest hidden leak and the best single move, and writes the leaking network
as an EPANET file so the finding can be checked in any copy of EPANET 2.2."""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

from .build import verify
from .scan import leaking_inp, scan
from .search import Audit


def main(argv=None) -> int:
    p = argparse.ArgumentParser(prog="blindleak.audit", description=__doc__.split("\n")[0])
    p.add_argument("inp", type=Path, help="EPANET .inp file")
    p.add_argument("--sensors", nargs="+", help="junction IDs with a pressure sensor (default: 4 spread evenly)")
    p.add_argument("--threshold", type=float, default=1.0, help="alarm threshold in metres of pressure drop")
    p.add_argument("--meter", type=float, help="also alarm when inflow rises by this share, e.g. 0.05")
    p.add_argument("--steps", type=int, default=60, help="leak sizes per junction, 2 to 60")
    p.add_argument("--positions", type=int, help="try only this many sensor positions, spread evenly (for large models)")
    p.add_argument("--out", type=Path, default=Path("hidden-leak.inp"))
    a = p.parse_args(argv)
    if not a.inp.is_file():
        p.error(f"no such file: {a.inp}")
    if not 2 <= a.steps <= 60 or a.threshold <= 0:
        p.error("--steps must be 2 to 60 and --threshold above 0")
    data = scan(a.inp, steps=a.steps, positions=a.positions)
    sensors = a.sensors or data["even"]
    where = data.get("positions") or data["junctions"]
    unknown = [s for s in sensors if s not in where]
    if unknown:
        p.error(f"not a usable sensor position in this model: {', '.join(unknown)}")
    audit = Audit(data, a.threshold, a.meter)
    at = audit.index(dict.fromkeys(sensors))
    d = audit.describe(at)
    j = data["junctions"].index(d.worst_at)
    size = int(audit.largest(audit.combined(at))[j])
    print(f"{a.inp.name}: {len(data['junctions'])} junctions, mean flow {data['flow']:.1f} L/s, "
          f"leaks tried up to {data['cap']:g} L/s, locked copy within {data['lockError']} m of the original")
    if size < 0:
        print("No hidden leak found at any size tried.")
    else:
        print(f"Largest hidden leak: {d.worst:.1f} L/s at junction {d.worst_at}; every sensor below {a.threshold} m")
        if a.meter is None:
            v = verify(data, d.sensors, d.worst_at, size, a.threshold)
            print(f"  Grown further, it reaches {v['exactLimit']:.1f} L/s before {v['limitEndsWhen']}")
        for i, s in enumerate(d.sensors):
            print(f"  sensor {s}: largest pressure drop {data['drop'][j][size][at[i]] / 1000:.3f} m")
        if not audit.seen:
            print("  No sensor position that stays quiet on normal days could catch this leak.")
        a.out.write_text(leaking_inp(data["locked"], d.worst_at, data["coeff"][j][size]))
        print(f"Leaking network written to {a.out}")
    print(f"Average over junctions of the largest hidden leak: {d.average:.1f} L/s; false alarms on "
          f"{d.false_alarms:.1%} of {len(data['noise'])} generated leak-free days")
    print(f"Junctions no allowed position can watch: {', '.join(data['junctions'][u] for u in audit.unseen) or 'none'}")
    for objective in ("worst", "average"):
        m = audit.move_one(at, objective)
        if m is None:
            print(f"No single move lowers the {objective} hidden leak.")
            continue
        n = audit.describe([m[1] if q == m[0] else q for q in at])
        if objective == "worst" and n.worst >= d.worst:
            print(f"No single move lowers the worst hidden leak. Sensors at all {len(audit.allowed)} quiet positions "
                  f"would still miss {audit.describe(audit.allowed).worst:.1f} L/s.")
            continue
        print(f"To lower the {objective}: move {audit.positions[m[0]]} to {audit.positions[m[1]]} "
              f"(worst {d.worst:.1f} -> {n.worst:.1f}, average {d.average:.1f} -> {n.average:.1f} L/s)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
