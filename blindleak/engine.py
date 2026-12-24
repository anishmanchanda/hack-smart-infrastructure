"""A thin, repeatable wrapper round the EPANET 2.2 toolkit that ships with WNTR.

Every run starts from the same initial state (tank levels, pump status and link
flows are re-initialised), so a result does not depend on the runs before it.

Units inside this package: pressure in metres of water, flow in litres per second.
"""
from __future__ import annotations

import logging
import os
import re
import tempfile
from dataclasses import dataclass
from pathlib import Path

import numpy as np

os.environ.setdefault("MPLCONFIGDIR", str(Path(tempfile.gettempdir()) / "blindleak-mpl"))
from wntr.epanet.toolkit import ENepanet  # noqa: E402

logging.getLogger("wntr.epanet.toolkit").setLevel(logging.CRITICAL)

# EPANET toolkit codes
EN_ELEVATION, EN_BASEDEMAND, EN_EMITTER, EN_DEMAND, EN_PRESSURE = 0, 1, 3, 9, 11
EN_NODECOUNT, EN_TANKCOUNT = 0, 1
EN_JUNCTION, EN_RESERVOIR, EN_TANK = 0, 1, 2
EN_DURATION, EN_REPORTSTEP = 0, 5
EN_INITFLOW = 10

HOUR = 3600
# litres per second in one unit of each EPANET flow unit, in toolkit order
LPS_PER_UNIT = [28.316846592, 0.0630901964, 43.8126363889, 52.6168042, 14.2764101568,
                1.0, 1 / 0.06, 1000 / 86.4, 1 / 3.6, 1 / 86.4]
UNIT_NAMES = ["CFS", "GPM", "MGD", "IMGD", "AFD", "LPS", "LPM", "MLD", "CMH", "CMD"]
M_PER_PSI = 0.3048 / 0.4333  # EPANET's own psi-to-feet factor


@dataclass
class Run:
    """Hourly results of one simulation. Rows are hours, columns are nodes."""
    pressure: np.ndarray  # metres, junctions only
    demand: np.ndarray    # L/s, junctions only; includes any leak flow
    supply: np.ndarray    # L/s leaving all reservoirs (the inlet meter)
    warned: bool          # EPANET raised a hydraulic warning


class Network:
    """An open EPANET model that can be re-run with leaks or altered demands."""

    def __init__(self, inp: str | Path, hours: int = 24):
        self.path = Path(inp)
        self.hours = hours
        self._tmp = tempfile.TemporaryDirectory(prefix="blindleak-")
        tmp = Path(self._tmp.name)
        self.en = ENepanet(version=2.2)
        self.en.ENopen(str(self.path), str(tmp / "r.rpt"), str(tmp / "r.bin"))
        self.en.ENsettimeparam(EN_DURATION, hours * HOUR)
        units = self.en.ENgetflowunits()
        self.units = UNIT_NAMES[units]
        self.flow = LPS_PER_UNIT[units]
        # US flow units report psi, SI units report metres
        self.head = M_PER_PSI if units <= 4 else 1.0
        m = re.search(r"^\s*EMITTER\s+EXPONENT\s+([\d.]+)", self.path.read_text(errors="replace"),
                      re.I | re.M)
        self.exponent = float(m.group(1)) if m else 0.5

        n = self.en.ENgetcount(EN_NODECOUNT)
        types = [self.en.ENgetnodetype(i) for i in range(1, n + 1)]
        self.j_index = [i + 1 for i, t in enumerate(types) if t == EN_JUNCTION]
        self.r_index = [i + 1 for i, t in enumerate(types) if t == EN_RESERVOIR]
        self.junctions = [self.en.ENgetnodeid(i) for i in self.j_index]
        self.base_demand = np.array([self.en.ENgetnodevalue(i, EN_BASEDEMAND) for i in self.j_index])
        self.own_emitter = np.array([self.en.ENgetnodevalue(i, EN_EMITTER) for i in self.j_index])
        self.en.ENopenH()

    def close(self):
        self.en.ENcloseH()
        self.en.ENclose()
        self._tmp.cleanup()

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()

    def run(self, leak: tuple[int, float] | None = None, demand_factor: np.ndarray | None = None) -> Run:
        """Simulate. `leak` is (junction position, emitter coefficient in the model's own units).

        `demand_factor` is an (hours + 1, junctions) array multiplying each junction's base demand.
        """
        en, nj = self.en, len(self.j_index)
        P = np.full((self.hours + 1, nj), np.nan)
        D = np.full_like(P, np.nan)
        S = np.full(self.hours + 1, np.nan)
        warned = False
        if leak:
            en.ENsetnodevalue(self.j_index[leak[0]], EN_EMITTER, self.own_emitter[leak[0]] + leak[1])
        try:
            en.ENinitH(EN_INITFLOW)
            now, last_hour = 0, -1
            while True:
                if demand_factor is not None:
                    hour = min(now // HOUR, self.hours)
                    if hour != last_hour:
                        for col in np.flatnonzero(self.base_demand):
                            en.ENsetnodevalue(self.j_index[col], EN_BASEDEMAND,
                                              self.base_demand[col] * demand_factor[hour, col])
                        last_hour = hour
                en.Warnflag = False
                t = en.ENrunH()
                warned |= en.Warnflag
                if t % HOUR == 0 and t // HOUR <= self.hours:
                    h = t // HOUR
                    P[h] = [en.ENgetnodevalue(i, EN_PRESSURE) for i in self.j_index]
                    D[h] = [en.ENgetnodevalue(i, EN_DEMAND) for i in self.j_index]
                    # EPANET reports flow into a reservoir as positive
                    S[h] = -sum(en.ENgetnodevalue(i, EN_DEMAND) for i in self.r_index)
                step = en.ENnextH()
                if step <= 0:
                    break
                now = t + step
        finally:
            if leak:
                en.ENsetnodevalue(self.j_index[leak[0]], EN_EMITTER, self.own_emitter[leak[0]])
            if demand_factor is not None:
                for col in np.flatnonzero(self.base_demand):
                    en.ENsetnodevalue(self.j_index[col], EN_BASEDEMAND, self.base_demand[col])
        return Run(P * self.head, D * self.flow, S * self.flow, warned)

    def coefficient(self, nominal_lps: float, pressure_m: float) -> float:
        """Emitter coefficient that would pass `nominal_lps` at the given pressure."""
        return (nominal_lps / self.flow) / (pressure_m / self.head) ** self.exponent
