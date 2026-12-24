"""Search the scan for hidden leaks and for better sensor positions.

Which leak sizes stay hidden is kept as one bit per size, so nothing here assumes that a
bigger leak is always easier to see. web/src/search.ts is a port of this file.
"""
from __future__ import annotations

from dataclasses import dataclass
from itertools import combinations

import numpy as np


@dataclass
class Layout:
    sensors: list[str]
    average: float        # L/s, mean over junctions of the largest leak hidden there
    worst: float          # L/s, among junctions some allowed position could catch (all, if there are none)
    worst_at: str
    at_cap: int           # junctions where even the largest leak tried stays hidden
    false_alarms: float   # share of leak-free noisy days with at least one alarm, meter included


class Audit:
    def __init__(self, data: dict, threshold: float, meter_share: float | None = None,
                 max_false: float | None = 0.01):
        self.data = data
        self.ids = data["junctions"]
        self.positions = data.get("positions") or self.ids  # where a sensor may go; all junctions if small enough
        self.limit = round(threshold * 1000)
        self.drop = np.asarray(data["drop"])              # junction, size, position
        self.leak = np.asarray(data["leak"], float)       # junction, size
        self.noise = np.asarray(data["noise"]).reshape(-1, len(self.positions))
        self.noise_inflow = np.asarray(data["noiseInflow"], float)
        quiet = np.asarray(data["bad"]) == 0
        self.meter = None if meter_share is None else meter_share * data["flow"]
        if self.meter is not None:
            quiet &= self.leak < self.meter
        self.bits = 1 << np.arange(self.leak.shape[1], dtype=np.uint64)
        hidden = (self.drop < self.limit) & quiet[:, :, None]
        self.mask = (hidden * self.bits[None, :, None]).sum(1).astype(np.uint64)  # junction, position
        self.false = (self.noise >= self.limit).mean(0)
        self.allowed = [c for c in range(len(self.positions)) if max_false is None or self.false[c] <= max_false]
        top = self.bits[-1]
        reach = np.bitwise_and.reduce(self.mask[:, self.allowed], axis=1) if self.allowed else self.mask[:, 0] | top
        # Junctions where the largest leak tried is hidden from every allowed position at once
        self.unseen = [j for j in range(len(self.ids)) if reach[j] & top]
        self.seen = [j for j in range(len(self.ids)) if j not in set(self.unseen)]

    def index(self, sensors) -> list[int]:
        return [self.positions.index(s) for s in sensors]

    def largest(self, mask: np.ndarray) -> np.ndarray:
        """Position of the highest set bit (the largest hidden size), or -1."""
        on = (mask[:, None] & self.bits[None, :]) > 0
        return np.where(on.any(1), on.shape[1] - 1 - on[:, ::-1].argmax(1), -1)

    def flows(self, mask: np.ndarray) -> np.ndarray:
        k = self.largest(mask)
        return np.where(k >= 0, self.leak[np.arange(len(k)), np.maximum(k, 0)], 0.0)

    def combined(self, positions) -> np.ndarray:
        return np.bitwise_and.reduce(self.mask[:, list(positions)], axis=1)

    def score(self, positions, objective: str = "average") -> tuple[float, float]:
        f = self.flows(self.combined(positions))
        average, worst = round(float(f.mean()), 6), float(f[self.seen].max()) if self.seen else 0.0
        return (average, worst) if objective == "average" else (worst, average)

    def describe(self, positions) -> Layout:
        positions = list(positions)
        mask = self.combined(positions)
        f = self.flows(mask)
        g = f.copy()
        if self.seen:  # otherwise nothing is catchable: report the largest leak hidden anywhere
            g[self.unseen] = -1
        j = int(g.argmax())
        alarm = (self.noise[:, positions] >= self.limit).any(1)
        if self.meter is not None:
            alarm |= self.noise_inflow >= self.meter
        return Layout([self.positions[p] for p in positions], round(float(f.mean()), 3), round(float(g[j]), 3),
                      self.ids[j], int(((mask & self.bits[-1]) > 0).sum()),
                      round(float(alarm.mean()), 4))

    def move_one(self, positions, objective: str = "average") -> tuple[int, int] | None:
        """Best (sensor to lift, new position), or None if no single move helps. Ties on the
        objective are settled by the other one, so a "worst" move may only lower the average."""
        positions = list(positions)
        best, move = self.score(positions, objective), None
        for i, old in enumerate(positions):
            rest = positions[:i] + positions[i + 1:]
            for c in self.allowed:
                if c not in positions:
                    s = self.score(rest + [c], objective)
                    if s < best:
                        best, move = s, (old, c)
        return move

    def add_one(self, positions, objective: str = "average") -> int | None:
        """Best position for one extra sensor."""
        free = [c for c in self.allowed if c not in positions]
        return min(free, key=lambda c: self.score([*positions, c], objective), default=None)

    def greedy(self, k: int, objective: str = "average") -> list[int]:
        chosen: list[int] = []
        while len(chosen) < min(k, len(self.allowed)):
            chosen.append(min((c for c in self.allowed if c not in chosen),
                              key=lambda c: self.score(chosen + [c], objective)))
        return chosen

    def random(self, k: int, draws: int = 500, seed: int = 7) -> np.ndarray:
        """Average hidden leak of random layouts drawn from the same allowed positions."""
        rng = np.random.default_rng(seed)
        return np.array([self.score(rng.choice(self.allowed, k, replace=False))[0] for _ in range(draws)])

    def exhaustive(self, k: int) -> tuple[list[int], int] | None:
        """The best average over every k-sensor layout, with the number of layouts tried.

        Uses the minimum over single-sensor results, which is only valid when detection rises
        with leak size. That is checked here, and None is returned if it does not hold.
        """
        if len(self.allowed) < k or ((self.mask & (self.mask + np.uint64(1))) != 0).any():
            return None
        single = np.stack([self.flows(self.mask[:, c]) for c in self.allowed]).astype(np.float32)
        n, best, pick, tried = len(self.allowed), np.inf, [], 0
        # Fix the first k - 2 positions, then score every pair that can follow them at once
        for first in combinations(range(n), k - 2):
            start = first[-1] + 1 if first else 0
            tail = single[start:]
            if len(tail) < 2:
                continue
            if first:
                tail = np.minimum(tail, single[list(first)].min(0))
            totals = np.full((len(tail), len(tail)), np.inf, np.float32)
            for i in range(len(tail) - 1):
                totals[i, i + 1:] = np.minimum(tail[i], tail[i + 1:]).sum(1)
            tried += len(tail) * (len(tail) - 1) // 2
            i, j = np.unravel_index(int(totals.argmin()), totals.shape)
            if totals[i, j] < best:
                best, pick = totals[i, j], [*first, start + int(i), start + int(j)]
        return [self.allowed[i] for i in pick], tried


METERS = [0.10, 0.05]  # inlet meter alarms offered as options, as a share of mean inflow


def options(data: dict, sensors: list[str], threshold: float) -> list[dict]:
    """What a utility could do next, scored the same way: nothing, move one, add one, watch the inlet meter."""
    a = Audit(data, threshold)
    s = a.index(sensors)
    m, extra = a.move_one(s), a.add_one(s)
    moved = s if m is None else [m[1] if p == m[0] else p for p in s]
    rows = [{"what": "keep", "detail": None, **vars(a.describe(s))}]
    if m is not None:
        rows.append({"what": "move", "detail": [a.positions[m[0]], a.positions[m[1]]], **vars(a.describe(moved))})
    if extra is not None:
        rows.append({"what": "add", "detail": a.positions[extra], **vars(a.describe([*s, extra]))})
    for share in METERS:
        rows.append({"what": "meter", "detail": share, **vars(Audit(data, threshold, share).describe(s))})
    return rows
