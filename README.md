# Blind Leak

**Finds the largest water leak your pressure sensors would miss, and which sensor to move.**

Utilities watch pressure sensors for leaks. Blind Leak attacks that monitoring plan instead of trusting it. Give it a water network model and its sensor positions, and it returns one concrete counterexample: a junction, a leak size, and every sensor still below its alarm. You can replay the leak in the browser or open the exported file in EPANET, the standard free water simulator.

![A hidden leak at junction 119 with every sensor below its alarm](docs/hidden-leak.png)

## What it found

On EPANET's Net3 example network (91 usable junctions, 690 L/s mean flow), with 4 sensors spread evenly and a 1.0 m alarm:

| | Start | Move 40 to 159 | Move 40 to 109 |
|---|---|---|---|
| Largest hidden leak | **99.3 L/s** at junction 119 | 96.9 L/s | 99.3 L/s |
| Average over junctions of the largest hidden leak | 77.6 L/s | 73.3 L/s | **66.6 L/s** |
| Junctions that hide the largest leak tried (100 L/s) | 59 | **24** | 36 |

- The hidden leak is 14% of mean flow. The closest call is sensor 123, which reads a 0.980 m drop.
- Moving one sensor catches that exact leak, but **no single move makes the single worst leak much smaller**. What improves is how much of the network is blind.
- One move lowers the average at all six thresholds tested on Net3 (0.5 to 2.0 m). On the 9-junction Net1 it helps at only two of the six.
- The best of all 82,251 four-sensor layouts averages 63.1 L/s. Greedy placement finds the same average. The median random layout gets 75.7 L/s.
- Adding an inlet flow meter that alarms at a 5% rise cuts the largest hidden leak to 34.5 L/s. That matters more than any sensor move, but it raises false alarms from 5.4% to 10.6% of generated normal days.
- The starting layout raises a false alarm on 5.4% of 500 generated leak-free days.

All of this is simulated. `python -m blindleak.build` recomputes the saved numbers; the page works out the meter case live.

## Run it

You need Node.js 22 or newer. Python 3.12 is needed only for the tests and for recomputing results.

```sh
./run.sh              # demo on http://localhost:8000, or PORT=9000 ./run.sh
./test.sh             # installs what it needs, runs every Python and web test
```

Both install into this folder only. After the first run the demo works offline. There is no server, account, API key or AI model behind it. `web/dist` is a static site that any static host can serve.

**Two-minute tour:** reveal the hidden leak, press *Replay in EPANET*, press *Move one sensor to catch the worst*, then scroll down to change the threshold or turn on the inlet meter. Click any junction to hide a leak there or add a sensor. *Audit your own .inp* runs the whole search on your file inside the browser; try `networks/Net2.inp`, where normal demand swings are so large that no quiet sensor position catches anything.

**From the command line:**

```sh
.venv/bin/python -m blindleak.audit networks/Net3.inp --sensors 123 601 219 40 --threshold 1.0
.venv/bin/python -m blindleak.build        # recompute everything the page shows
```

## Method

1. **Lock the normal day.** Run the original model for 24 hours, then write a copy in which tank levels and pump states follow that recorded day. Without this, a leak shifts the minute a pump switches, and the comparison measures pump timing instead of the leak. The copy matches the original normal day to within 1 mm of pressure (tested).
2. **Simulate leaks.** At each junction, try 40 sizes up to 15% of mean flow, rounded to two figures (100 L/s on Net3). A leak is an EPANET emitter, `q = C * p^0.5`, with `C` chosen so the nominal size flows at that junction's mean normal pressure.
3. **Read the sensors.** A sensor alarms if any hourly pressure is at least the threshold below the normal day at the same hour: `max over h of (p_normal(h) - p_leak(h)) >= threshold`.
4. **Find what stays hidden.** For each junction, take the largest size that no sensor sees. The search checks every size, so it does not assume bigger leaks are easier to see. Runs with solver warnings or non-positive pressure do not count as hidden.
5. **Refine and rerun.** The headline leak is written to a new file, simulated again, then bisected to its exact limit (101.6 L/s on Net3).
6. **Move one sensor.** Try every sensor in every allowed position. A position is allowed if it stays quiet on at least 99% of 500 generated leak-free days, with 3% network-wide daily noise and 10% noise per junction per hour.

"Largest hidden leak" covers only junctions that some allowed position could catch. On Net3 at 1.0 m, 7 junctions cannot be watched from any allowed position; the page lists them, and they still count in the average.

The starting layout follows a rule fixed before results were seen: the most central junction by pipe length, then always the junction farthest from existing sensors.

## How it is checked

- The search runs twice, in Python (WNTR's EPANET 2.2) and in TypeScript (EPANET 2.2 as WebAssembly). Tests require the same locked file, readings within 1 mm, and identical search results at every threshold.
- The exported headline files are also run through WNTR's own reader and simulator.
- Small cases are compared with brute force. Click-through tests run the page against the real solver.
- `examples/` holds the normal and leaking files. Open both in EPANET and compare pressure at the sensors.

## Limits

- Not a field-validated detector. Real use needs a calibrated model of the real network.
- Thresholds, sensor layouts and noise levels are assumptions. Change the first two in the page.
- Because tank levels are held to the recorded day, a sensor next to a tank sees almost nothing. Sensor 40 on Net3 is one.
- One leak at a time, running all day, with no sensor error.
- Many junctions hide even the largest leak tried, so their true limit is higher.
- The browser version accepts up to 400 junctions and uses fewer leak sizes and noise days above 120. Its noise generator differs from Python's, so its false-alarm rates on your own file can differ slightly.

## Where it could help

Checking a sensor plan before buying or relocating sensors, showing which districts a pressure alarm cannot speak for, and deciding whether a flow meter is worth more than another pressure sensor.

## Prior work

Leak detection and sensor placement are long-studied fields, and this project does not claim to have invented either. Its contribution is the worst-case search plus evidence anyone can replay. Background:

- R. Pudar and J. Liggett, "Leaks in Pipe Networks", *Journal of Hydraulic Engineering*, 1992.
- A. Ostfeld et al., "The Battle of the Water Sensor Networks (BWSN)", *Journal of Water Resources Planning and Management*, 2008.
- K. Klise et al., "A software framework for assessing the resilience of drinking water systems to disasters with an example earthquake case study" (WNTR), *Environmental Modelling & Software*, 2017.

These were cited from general knowledge while offline. Check the details before quoting them.

## Credits

| Used | For | Licence |
|---|---|---|
| [WNTR](https://github.com/USEPA/WNTR) 1.5 | Python access to EPANET 2.2 | Revised BSD |
| EPANET 2.2 | Hydraulic solver | US EPA original in the public domain; OWA version MIT |
| [epanet-js](https://github.com/modelcreate/epanet-js) | EPANET in the browser | MIT |
| Net1, Net2, Net3 | EPANET example networks, copied from WNTR | Distributed with WNTR (Revised BSD) |
| NumPy, pandas, SciPy, NetworkX, Matplotlib | Search, and WNTR's own needs | BSD-style |
| React, Vite, Vitest, Testing Library, jsdom | Page and tests | MIT |
| TypeScript | Page | Apache 2.0 |

**AI disclosure:** Claude Code, an AI coding agent, wrote the code, tests and this document, and AI helped choose the idea.

Code licence: MIT.
