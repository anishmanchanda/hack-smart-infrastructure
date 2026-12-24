"""State-locked copy of an EPANET model.

A utility already measures its tank levels and pump states, and feeds them to its
model when it works out what a pressure sensor *should* read. This module does the same:
it runs the original network once, records every tank level and every pipe/pump status on
the hour, and writes a plain EPANET file in which

  * each tank is a fixed-head node that follows the recorded hourly level,
  * controls and rules are replaced by the recorded open/closed schedule,
  * demand, head and speed patterns are resampled to one value per hour.

Without this, any leak (or any random change in demand) shifts the minute at which a pump
switches, and the comparison measures pump timing rather than the leak.

web/src/lock.ts is a port; tests check that both write the same file.
"""
from __future__ import annotations

import math
import tempfile
from pathlib import Path

from wntr.epanet.toolkit import ENepanet

from .engine import EN_DURATION, EN_NODECOUNT, EN_TANK, HOUR

EN_LINKCOUNT, EN_HEAD, EN_STATUS, EN_INITFLOW = 2, 10, 11, 10
EN_HYDSTEP, EN_PATTERNSTEP, EN_PATTERNSTART = 1, 3, 4
EN_PATCOUNT = 3
KEEP = ["TITLE", "JUNCTIONS", "RESERVOIRS", "PIPES", "PUMPS", "VALVES", "DEMANDS", "EMITTERS",
        "CURVES", "PATTERNS", "STATUS", "CONTROLS", "TIMES", "OPTIONS", "COORDINATES", "VERTICES"]


def sections(text: str) -> dict[str, list[list[str]]]:
    """Token rows of each section, comments removed."""
    out: dict[str, list[list[str]]] = {}
    name = ""
    for line in text.splitlines():
        line = line.split(";")[0].strip()
        if not line:
            continue
        if line.startswith("["):
            name = line.strip("[]").upper()
            # EPANET accepts abbreviated headings such as [JUNC]
            name = next((k for k in KEEP + ["TANKS"] if k.startswith(name[:4])), name)
            if name == "END":
                break
            out.setdefault(name, [])
        else:
            out.setdefault(name, []).append(line.split())
    return out


def fixed(x: float) -> str:
    """Four decimals, rounding halves up, identical in Python and JavaScript."""
    v = math.floor(x * 10000 + 0.5) / 10000
    return f"{v + 0.0:.4f}"


def lock(inp: str | Path, hours: int = 24, tanks: str = "held") -> str:
    """Return the text of the state-locked model.

    tanks="float" keeps the real tanks, so a leak can drain them, and locks only pumps and pipes.
    It exists to measure how much the tank assumption matters. The browser uses "held" only.
    """
    floating = tanks == "float"
    sec = sections(Path(inp).read_text(errors="replace"))
    with tempfile.TemporaryDirectory(prefix="blindleak-") as tmp:
        en = ENepanet(version=2.2)
        en.ENopen(str(inp), f"{tmp}/r.rpt", f"{tmp}/r.bin")
        try:
            en.ENsettimeparam(EN_DURATION, hours * HOUR)
            if en.ENgettimeparam(EN_HYDSTEP) > HOUR:
                en.ENsettimeparam(EN_HYDSTEP, HOUR)
            step, start = en.ENgettimeparam(EN_PATTERNSTEP), en.ENgettimeparam(EN_PATTERNSTART)
            tank_nodes = [i for i in range(1, en.ENgetcount(EN_NODECOUNT) + 1) if en.ENgetnodetype(i) == EN_TANK]
            links = [i for i in range(1, en.ENgetcount(EN_LINKCOUNT) + 1) if en.ENgetlinktype(i) in (1, 2)]
            heads: dict[int, list[float]] = {i: [] for i in tank_nodes}
            state: dict[int, list[int]] = {i: [] for i in links}
            en.ENopenH()
            en.ENinitH(EN_INITFLOW)
            while True:
                t = en.ENrunH()
                if t % HOUR == 0:
                    for i in tank_nodes:
                        heads[i].append(en.ENgetnodevalue(i, EN_HEAD))
                    for i in links:
                        state[i].append(1 if en.ENgetlinkvalue(i, EN_STATUS) > 0 else 0)
                if en.ENnextH() <= 0:
                    break
            en.ENcloseH()
            tank_rows = [(en.ENgetnodeid(i), heads[i]) for i in tank_nodes]
            ids = {en.ENgetlinkindex(r[0]): r[0] for k in ("PIPES", "PUMPS") for r in sec.get(k, [])}
            link_rows = [(ids[i], state[i]) for i in links]
        finally:
            en.ENclose()

    patterns: dict[str, list[float]] = {}
    for r in sec.get("PATTERNS", []):
        patterns.setdefault(r[0], []).extend(float(x) for x in r[1:])

    changing = [(name, s) for name, s in link_rows if len(set(s)) > 1]
    always_closed = [name for name, s in link_rows if set(s) == {0}]
    moving = {name for name, _ in changing} | set(always_closed)
    cv = {r[0] for r in sec.get("PIPES", []) if r[-1].upper() == "CV"}
    changing = [c for c in changing if c[0] not in cv]

    rows: dict[str, list[list[str]]] = {k: [list(r) for r in sec.get(k, [])] for k in KEEP}
    rows["TITLE"] = [["Blind", "Leak", "state-locked", "copy", "of", "an", "EPANET", "network."],
                     ["Tank", "levels", "and", "pump", "states", "follow", "a", "recorded", "normal", "day."]]
    if floating:
        tank_rows = []
    for k, (name, h) in enumerate(tank_rows):
        rows["RESERVOIRS"].append([name, "1", f"BLT{k + 1}"])
    rows["PATTERNS"] = []
    for name, values in patterns.items():
        resampled = [values[((h * HOUR + start) // step) % len(values)] for h in range(hours + 1)]
        rows["PATTERNS"] += _pattern(name, resampled)
    for k, (name, h) in enumerate(tank_rows):
        rows["PATTERNS"] += _pattern(f"BLT{k + 1}", h)
    rows["STATUS"] = [r for r in rows["STATUS"] if r[0] not in moving]
    rows["STATUS"] += [[n, "CLOSED"] for n in always_closed if n not in cv]
    rows["STATUS"] += [[n, "OPEN" if s[0] else "CLOSED"] for n, s in changing]
    rows["CONTROLS"] = [["LINK", n, "OPEN" if s[h] else "CLOSED", "AT", "TIME", str(h)]
                        for n, s in changing for h in range(1, hours + 1) if s[h] != s[h - 1]]
    rows["TIMES"] = [["Duration", f"{hours}:00"], ["Hydraulic", "Timestep", "1:00"],
                     ["Pattern", "Timestep", "1:00"], ["Pattern", "Start", "0:00"],
                     ["Report", "Timestep", "1:00"]]
    drop = {"QUALITY", "MAP", "HYDRAULICS", "SEGMENTS"}
    rows["OPTIONS"] = [r for r in rows["OPTIONS"] if r[0].upper() not in drop]
    order = KEEP
    if floating:
        rows["TANKS"] = sec.get("TANKS", [])
        order = KEEP[:3] + ["TANKS"] + KEEP[3:]
    return "\n".join(f"[{k}]\n" + "".join(" ".join(r) + "\n" for r in rows[k]) for k in order) + "\n[END]\n"


def _pattern(name: str, values: list[float]) -> list[list[str]]:
    return [[name] + [fixed(v) for v in values[i:i + 6]] for i in range(0, len(values), 6)]
