# Blind Leak

**Finds the leak your pressure sensors would miss, how big it can get, and what to do about it.**

Utilities watch pressure sensors for leaks. Blind Leak attacks that monitoring plan instead of trusting it. Give it a water network model and its sensor positions, and it returns one concrete counterexample: a junction, a leak size, and every sensor still below its alarm. You can replay the leak in the browser or open the exported file in EPANET, the standard free water simulator.

[Demo video](media/demo.mp4) | [Live demo]([[DEMO]]) | [Repository]([[REPO]]) | [Slides](deck.html)

![A hidden leak at junction 127 with every sensor below its alarm](docs/hidden-leak.png)

## The main result

On Net3, an EPANET example network with four pressure sensors, adding an alarm on a 10% rise in total supply cuts the largest hidden leak:

| Net3, largest leak no alarm sees | Pressure sensors only | With the 10% supply alarm |
|---|---|---|
| Tank levels held to a normal day (1.0 m alarm) | 257 L/s | 69 L/s |
| Tanks free to drain (2.25 m alarm, to keep false alarms under 1%) | 329 L/s | 69 L/s |

The result holds under both tank treatments, although the worst junction is different in each. "Total supply" is inflow plus water drawn from tanks, averaged over the day. Utilities can and do watch supply. What the search adds is a figure for what each arrangement still cannot see, and where.

The first column uses simulated leak sizes; bisected to the true limit, 257 becomes 263 L/s.

## Measured results

Four sensors, spread evenly over quiet positions away from tanks. Everything is simulated.

| | Net3 | KY4, Kentucky district |
|---|---|---|
| Junctions that can leak | 91 | 959 |
| Mean demand | 690 L/s | 64 L/s |
| Still unseen on 9 in 10 days with demand noise and sensor error, tanks held | 200 L/s at junction 127 | 197 L/s at junction J-258 |
| Largest hidden leak on the noise-free day, tanks held | 263 L/s | 242 L/s |
| Largest hidden leak, tanks free to drain | 329 L/s at junction 60 | 7 L/s at junction J-115 |
| Largest hidden leak after moving one sensor | no change | no change |
| Average hidden leak, before and after that move | 142 to 114 L/s | 31 to 25 L/s |
| Largest hidden leak with a 10% supply alarm, tanks held | 69 L/s | 6 L/s |

**Read KY4 with care.** Its 242 L/s is more than three times the district's whole demand, and it exists only while tank levels are held to a normal day. If the tanks can drain, it falls to 7 L/s.

**The decision on Net3:** do not buy a fifth pressure sensor to catch the worst leak. Sensors at all 29 quiet positions would still miss it. The supply alarm gives false alarms on 0.4% of generated normal days. Over 30 days at an assumed $0.50 per m3, the largest hidden leak is $332,870 of water without it and $89,182 with it.

Averages and options use the simulated size just below each limit (257 L/s for the 263 limit on Net3, 230 for 242 on KY4).

![The decision table for Net3](docs/decision.png)

![The 959-junction KY4 network with its worst hidden leak](docs/district.png)

### Reproduce each number

Run `./test.sh` once first; it creates `.venv`.

| Result | Command |
|---|---|
| Net3 worst hidden leak (256.8, bisected to 262.9 L/s), average, false alarms, one-move advice | `.venv/bin/python -m blindleak.audit networks/Net3.inp --sensors 123 601 253 131 --threshold 1.0` |
| Net3 with the supply alarm, tanks held (68.8 L/s) | the same command with `--meter 0.1` |
| Every Net3 number, including noise, tanks and the decision table | `.venv/bin/python -m blindleak.build net3` (about two minutes) |
| Every KY4 number | `.venv/bin/python -m blindleak.build ky4` (much longer) |
| Net3 supply alarm with tanks free to drain (329 to 69 L/s) | the snippet below |

`blindleak.build` rewrites the saved results in `web/public/data` and the files in `examples/`.

```sh
.venv/bin/python - <<'EOF'
from blindleak.scan import scan
from blindleak.search import Audit
data = scan("networks/Net3.inp", tanks="float")
for meter in (None, 0.1):
    a = Audit(data, 2.25, meter)
    d = a.describe(a.index(["123", "601", "253", "131"]))
    print(meter, d.worst, d.worst_at, d.false_alarms)
EOF
```

### How far to trust it

- **The tank assumption matters most.** The search holds tank levels to a normal day, as if the utility fed measured levels to its model. If Net3's tanks are free to drain, at the same 1% false alarm limit, the average hidden leak falls from 142 to 62 L/s and junction 127 hides 78 L/s, but the worst leak becomes 329 L/s at junction 60. On KY4 the average falls from 31 to 5 L/s and the worst leak from 230 to 7 L/s. A model that is only fed the measured tank levels lets the tank hide the leak, so compare tank levels, or total supply, with a normal day too.
- **The starting layout matters less.** From 200 random quiet layouts on Net3, one move cuts the average by 22% in the middle case (9% to 30% for the middle 90%). For the largest hidden leak the cut is 60% (2% to 70%). Our starting layout already sits at the limit for the largest leak, so moving a sensor cannot improve it.
- **A careless layout is worse.** Even spacing that ignores tanks puts sensor 40 beside a tank, where it reads nothing. That layout hides 307 L/s, and one move cuts its average by 15%.
- **"Hidden" means hidden on the noise-free day** unless noise is mentioned. With noise, the 257 L/s leak trips an alarm on 79% of 500 generated days, because it sits close to the threshold.

## Run it

You need Node.js 22 or newer. Python 3.12 is needed only for the tests and for recomputing results.

```sh
./run.sh              # demo on http://localhost:8000, or PORT=9000 ./run.sh
./test.sh             # installs what it needs, runs every Python and web test
```

Both install into this folder only. After the first run the demo works offline. There is no server, account, API key or AI model behind it.

**Put it online:** the built site in `web/dist` is static. `.github/workflows/pages.yml` publishes it to GitHub Pages on every push to `main`, once *Settings > Pages > Source* is set to *GitHub Actions*.

**Two-minute tour:** reveal the hidden leak, press *Replay in EPANET*, press *Move one sensor*, then *Watch the inlet flow meter too*. Scroll down for the decision table and the checks. Switch the network to KY4 for the district-size case. Click any junction to hide a leak there or add a sensor. *Audit your own .inp* runs the whole search on your file inside the browser, for up to 400 junctions.

**From the command line:**

```sh
.venv/bin/python -m blindleak.audit networks/Net3.inp --sensors 123 601 253 131 --threshold 1.0
.venv/bin/python -m blindleak.build net3 net1   # about two minutes
.venv/bin/python -m blindleak.build             # everything; KY4 takes much longer
```

## How it works

1. **Lock the normal day.** Run the original model for 24 hours, then write a copy in which tank levels and pump states follow that recorded day. Without this, a leak shifts the minute a pump switches, and the comparison measures pump timing instead of the leak. The copy matches the original normal day to within 1 mm of pressure (tested).
2. **Simulate leaks.** At each junction, try 60 sizes from 1% to 145% of mean flow (KY4: 40 sizes, up to about 5 times mean flow). A leak is an EPANET emitter, `q = C * p^0.5`, with `C` chosen so the nominal size flows at that junction's mean normal pressure.
3. **Read the sensors.** A sensor alarms if any hourly pressure is at least the threshold below the normal day at the same hour: `max over h of (p_normal(h) - p_leak(h)) >= threshold`.
4. **Find what stays hidden.** For each junction, take the largest size that no sensor sees. The search checks every size, so it does not assume bigger leaks are easier to see. Runs with solver warnings or non-positive pressure do not count as hidden.
5. **Bisect the true limit.** The headline leak is written to a new file, simulated again, then grown until a sensor notices. The saved results also bisect every junction for the starting and moved layouts. A test fails if the headline leak reaches the largest size tried.
6. **Move one sensor.** Try every sensor in every allowed position. A position is allowed if it stays quiet on at least 99% of 500 generated leak-free days. Those days have 3% network-wide daily demand noise, 10% noise per junction per hour, and 0.1 m error on each reading.
7. **Compare the options.** Keep, move one, add one, or alarm on total supply: inflow plus water drawn from tanks, averaged over the day.

"Largest hidden leak" covers only junctions that some allowed position could catch. On Net3 at 1.0 m, junctions 20, 40 and 50 sit beside tanks and cannot be watched by pressure at all; watch the tank level there. The page lists such junctions, and they still count in the average.

KY4 searches 60 candidate sensor positions, spread evenly, with leaks at all 959 junctions.

The starting layout spreads four sensors by pipe length: the most central position first, then always the one farthest from existing sensors. It skips junctions joined to a tank or reservoir and positions that are noisy at 1.0 m.

## How it is checked

- The search runs twice, in Python (WNTR's EPANET 2.2) and in TypeScript (EPANET 2.2 as WebAssembly). Tests require the same locked file, readings within 1 mm, and the same search results. The full simulation comparison covers Net1 and part of Net3; KY4 is compared on its locked file, its search at 1.0 m and its headline replay.
- The exported headline files are also run through WNTR's own reader and simulator.
- Small cases are compared with brute force. Click-through tests run the page against the real solver.
- `examples/` holds the normal and leaking files. Open both in EPANET and compare pressure at the sensors.

## Limits

- Not a field-validated detector. Real use needs a calibrated model of the real network.
- Demand noise and sensor error are generated. No measured demand or sensor data is used.
- Thresholds, sensor layouts, noise levels, water price and days unnoticed are assumptions. The page lets you change all of them except the noise.
- The decision table on the page assumes tank levels are held. The supply alarm was checked with draining tanks on Net3 only, with the snippet above.
- The supply alarm assumes the utility can measure all inflow and every tank level.
- No utility or practitioner has reviewed this.
- One leak at a time, running all day.

## Prior work

Leak detection and sensor placement are long-studied fields, and this project does not claim to have invented either. Its contribution is the worst-case search plus evidence anyone can replay. Background, each checked against the project's own published package:

- K. A. Klise, M. Bynum, D. Moriarty, R. Murray, "A software framework for assessing the resilience of drinking water systems to disasters with an example earthquake case study", *Environmental Modelling and Software* 95, 420-431, 2017, [doi:10.1016/j.envsoft.2017.06.022](https://doi.org/10.1016/j.envsoft.2017.06.022). The WNTR paper.
- K. A. Klise, B. Nicholson, C. D. Laird, *Sensor Placement Optimization using Chama*, Sandia Report SAND2017-11472, 2017. Optimal sensor placement.
- [BattLeDIM 2020](https://github.com/KIOS-Research/BattLeDIM), the Battle of the Leakage Detection and Isolation Methods, organised by S. G. Vrachimis and others. A benchmark for finding leaks from sensor data.

## What was reused

No code from the entrant's earlier projects (see [REUSED.md](REUSED.md)). Third-party libraries and network files:

| Used | For | Licence |
|---|---|---|
| [WNTR](https://github.com/USEPA/WNTR) 1.5 | Python access to EPANET 2.2 | Revised BSD |
| EPANET 2.2 | Hydraulic solver | US EPA original in the public domain; OWA version MIT |
| [epanet-js](https://github.com/modelcreate/epanet-js) | EPANET in the browser | MIT |
| Net1, Net2, Net3 | EPANET example networks, copied from WNTR | Distributed with WNTR (Revised BSD) |
| KY4 | Public Kentucky network models (University of Kentucky; Jolly et al., 2014), copied from WNTR | Distributed with WNTR (Revised BSD) |
| NumPy, pandas, SciPy, NetworkX, Matplotlib | Search, and WNTR's own needs | BSD-style |
| React, Vite, Vitest, Testing Library, jsdom | Page and tests | MIT |
| TypeScript | Page | Apache 2.0 |
| PyQt6-WebEngine, FFmpeg | Recording the demo video only (`tools/film.py`); not needed to run | GPL; LGPL/GPL |

## AI use

This project was built with Claude agents (Claude Code) directed by the entrant. The agents wrote or helped write the code, tests, documentation, slides and demo material, and AI helped choose the idea and draft the submission. The demo video is narrated by a synthetic text-to-speech voice (Kokoro or macOS text to speech). The finished tool itself uses no AI model.

Code licence: MIT.
