import json
from itertools import combinations
from pathlib import Path

import numpy as np
import pytest

from blindleak import audit as cli
from blindleak.build import DEFAULT, exact, results
from blindleak.engine import Network
from blindleak.lock import lock
from blindleak.scan import by_the_source, leaking_inp, scan, starting_layout
from blindleak.search import Audit, options

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "web" / "public" / "data"


def load(key):
    return json.loads((DATA / f"{key}.json").read_text()), json.loads((DATA / f"{key}.results.json").read_text())


@pytest.fixture(scope="module")
def net3():
    return load("net3")


@pytest.fixture()
def locked3(net3, tmp_path):
    p = tmp_path / "locked.inp"
    p.write_text(net3[0]["locked"])
    return p


def test_leak_takes_water_and_lowers_pressure(locked3):
    with Network(locked3) as net:
        base, j = net.run(), net.junctions.index("119")
        r = net.run((j, net.coefficient(50, base.pressure[:, j].mean())))
        assert (r.demand - base.demand)[:, j].mean() == pytest.approx(50, rel=0.05)
        assert (r.pressure[:, j] < base.pressure[:, j]).all()
        # The reservoirs and tanks supply the extra water; nobody else's demand changes
        others = np.arange(len(net.junctions)) != j
        assert np.allclose(r.demand[:, others], base.demand[:, others])
        assert np.array_equal(net.run().pressure, base.pressure), "a leak must not linger in the next run"


def test_units_metric_and_us_files_agree():
    """Net1 rewritten in litres per second and metres gives the same readings."""
    import tempfile
    import wntr
    wn = wntr.network.WaterNetworkModel(str(ROOT / "networks" / "Net1.inp"))
    with tempfile.TemporaryDirectory() as tmp:
        wntr.network.write_inpfile(wn, f"{tmp}/si.inp", units="LPS")
        with Network(ROOT / "networks" / "Net1.inp") as us, Network(f"{tmp}/si.inp") as si:
            assert (us.units, si.units) == ("GPM", "LPS")
            a, b = us.run(), si.run()
            assert np.allclose(a.pressure, b.pressure, atol=0.05)
            assert np.allclose(a.demand, b.demand, atol=0.01)


@pytest.mark.parametrize("name", ["Net1", "Net2", "Net3"])
def test_locked_copy_matches_the_original_day(name, tmp_path):
    p = tmp_path / "l.inp"
    p.write_text(lock(ROOT / "networks" / f"{name}.inp"))
    with Network(ROOT / "networks" / f"{name}.inp") as a, Network(p) as b:
        cols = [a.junctions.index(j) for j in b.junctions]
        assert np.abs(a.run().pressure[:, cols] - b.run().pressure).max() < 0.001


def test_demand_noise_changes_every_hour(locked3):
    """Regression: every hour once reused the factor of hour 1."""
    with Network(locked3) as net:
        base = net.run()
        f = np.ones_like(base.demand) * (1 + np.arange(25) / 100)[:, None]
        r = net.run(demand_factor=f)
        assert np.allclose(r.demand, base.demand * f, rtol=1e-4)
        assert np.array_equal(net.run().demand, base.demand)


def test_headline_leak_in_a_fresh_file_through_wntr(net3, tmp_path):
    """Open the exported files with WNTR's own reader and simulator, not our wrapper."""
    import wntr
    data, res = net3
    h = res["headline"]
    coeff = data["coeff"][data["junctions"].index(h["junction"])][h["size"]]
    pressure = []
    for name, text in (("a", data["locked"]), ("b", leaking_inp(data["locked"], h["junction"], coeff))):
        (tmp_path / f"{name}.inp").write_text(text)
        wn = wntr.network.WaterNetworkModel(str(tmp_path / f"{name}.inp"))
        sim = wntr.sim.EpanetSimulator(wn).run_sim(file_prefix=str(tmp_path / f"{name}-run"))
        pressure.append(sim.node["pressure"])
    drop = (pressure[0] - pressure[1]).max()
    for sensor, saved in h["drops"].items():
        assert drop[sensor] == pytest.approx(saved, abs=0.005)
        assert drop[sensor] < res["defaultThreshold"]
    # The leak is real at its own junction too, and agrees with the scan there
    j = data["junctions"].index(h["junction"])
    assert drop[h["junction"]] == pytest.approx(data["drop"][j][h["size"]][j] / 1000, abs=0.005)


def test_net1_scan_reproduces_the_saved_file():
    saved, _ = load("net1")
    fresh = scan(ROOT / "networks" / "Net1.inp")
    for k in ("locked", "sizes", "junctions", "even", "cap"):
        assert fresh[k] == saved[k], k
    for k, slack in (("drop", 1), ("leak", 0.01), ("noise", 1), ("noiseInflow", 0.01), ("bad", 0)):
        assert np.abs(np.array(fresh[k]) - np.array(saved[k])).max() <= slack, k


@pytest.mark.parametrize("key", ["net1", "net3"])
def test_saved_results_follow_from_the_saved_scan(key):
    data, saved = load(key)
    fresh = json.loads(json.dumps(results(data)))
    assert fresh == {k: saved[k] for k in fresh}


def test_district_network_results_follow_from_its_scan():
    """The large network is slow to search in full, so check its default threshold and its options."""
    data, saved = load("ky4")
    row = next(r for r in saved["table"] if r["threshold"] == DEFAULT)
    a = Audit(data, DEFAULT)
    s = a.index(saved["start"])
    assert len(data["geometry"]["nodes"]) > 959 and len(data["positions"]) == 60
    assert vars(a.describe(s)) == row["start"]
    m = a.move_one(s)
    assert [a.positions[m[0]], a.positions[m[1]]] == [row["moved"]["from"], row["moved"]["to"]]
    assert json.loads(json.dumps(options(data, saved["start"], DEFAULT))) == saved["options"]


@pytest.mark.parametrize("key", ["net3", "ky4", "net1"])
def test_worst_leak_is_not_cut_off_by_the_largest_size_tried(key):
    data, saved = load(key)
    a = Audit(data, DEFAULT)
    k = a.largest(a.combined(a.index(saved["start"])))
    assert k[a.ids.index(saved["headline"]["junction"])] < len(data["sizes"]) - 1
    assert data["cap"] > data["flow"]


def test_exact_limits_lie_between_neighbouring_sizes(net3):
    """Bisect every junction again, and check the true worst is where the size grid says it is."""
    data, saved = net3
    fresh = exact(data, [saved["start"]])[0]
    assert fresh == saved["exact"]["start"]
    grid = next(r for r in saved["table"] if r["threshold"] == DEFAULT)["start"]
    step = data["sizes"][1] / data["sizes"][0]
    assert grid["average"] <= fresh["average"] <= grid["average"] * step
    assert grid["worst"] <= fresh["worst"] <= grid["worst"] * step
    assert fresh["worst"] == pytest.approx(saved["headline"]["exactLimit"], rel=0.002)


def test_floating_tanks_keep_the_tanks_and_the_pump_schedule(tmp_path):
    drops = {}
    for mode in ("held", "float"):
        text = lock(ROOT / "networks" / "Net3.inp", tanks=mode)
        assert ("[TANKS]" in text) == (mode == "float") and "AT TIME" in text
        p = tmp_path / f"{mode}.inp"
        p.write_text(text)
        with Network(p) as net:
            base, j = net.run(), net.junctions.index("50")
            r = net.run((j, net.coefficient(200, base.pressure[:, j].mean())))
            drops[mode] = (base.pressure - r.pressure)[:, j].max()
    # Beside a tank a leak barely shows while the tank level is held, but it drains a real tank
    assert drops["float"] > 5 * drops["held"]


def test_starting_layout_is_the_stated_rule(net3):
    data, res = net3
    assert res["start"] == data["even"] == starting_layout(data["geometry"], data["junctions"], data["noise"], 4)
    a = Audit(data, 1.0)
    assert set(a.index(res["start"])) <= set(a.allowed)
    assert not set(res["start"]) & by_the_source(data["geometry"])


def test_hidden_really_means_every_sensor_below_threshold(net3):
    data, res = net3
    a = Audit(data, DEFAULT)
    s = a.index(res["start"])
    size = a.largest(a.combined(s))
    for j in range(len(a.ids)):
        if size[j] >= 0:
            assert a.drop[j, size[j], s].max() < 1000
        for bigger in range(size[j] + 1, a.leak.shape[1]):
            assert a.drop[j, bigger, s].max() >= 1000 or data["bad"][j][bigger]


def test_exhaustive_and_single_move_match_brute_force():
    data, _ = load("net1")
    a = Audit(data, 1.0, max_false=None)
    best = min(a.score(c)[0] for c in combinations(a.allowed, 3))
    pick, tried = a.exhaustive(3)
    assert a.score(pick)[0] == pytest.approx(best, abs=1e-4) and tried == 84
    s = a.index(data["even"])
    options = [a.score([c if p == old else p for p in s]) for old in s for c in a.allowed if c not in s]
    old, new = a.move_one(s)
    assert a.score([new if p == old else p for p in s]) == min(options)


def test_search_copes_when_a_bigger_leak_is_harder_to_see():
    data = {"junctions": ["a", "b"], "flow": 10, "leak": [[1, 2, 3], [1, 2, 3]], "bad": [[0] * 3] * 2,
            "drop": [[[0, 0], [5000, 0], [0, 5000]], [[0, 0], [5000, 5000], [5000, 5000]]],
            "noise": [[0, 0]], "noiseInflow": [0]}
    a = Audit(data, 1.0)
    assert a.flows(a.combined([0]))[0] == 3
    assert a.flows(a.combined([0, 1]))[0] == 1
    assert a.exhaustive(2) is None


def test_meter_limits_hidden_flow_and_adds_its_false_alarms(net3):
    data, res = net3
    plain, metered = Audit(data, 1.0), Audit(data, 1.0, 0.05)
    s = plain.index(res["start"])
    assert metered.describe(s).worst < 0.05 * data["flow"]
    assert metered.describe(s).false_alarms > plain.describe(s).false_alarms


def test_command_line_audit(tmp_path, capsys):
    out = tmp_path / "leak.inp"
    assert cli.main([str(ROOT / "networks" / "Net1.inp"), "--sensors", "11", "23", "--steps", "6", "--out", str(out)]) == 0
    said = capsys.readouterr().out
    assert "Largest hidden leak" in said and "Grown further" in said
    with Network(out) as net:
        assert not net.run().warned
    with pytest.raises(SystemExit):
        cli.main([str(ROOT / "networks" / "Net1.inp"), "--sensors", "nope", "--steps", "2"])
