# Submission answers

Suggested track: Water Resource Management.

## Project Title

Blind Leak: finding the water leak your pressure sensors would miss

## Project Description

**Problem.** Water utilities watch pressure sensors for leaks. A leak can stay below every sensor's alarm, and the sensors reading normal does not say how large that leak could be or where it is.

**Solution.** Blind Leak attacks a monitoring plan instead of trusting it. Given a water network model and sensor positions, it returns a concrete counterexample: a junction and a leak size that no sensor sees. You can replay it in the browser or open the exported file in EPANET. It then compares actions: keep the layout, move a sensor, add one, or alarm on total supply.

**Methodology.** It simulates a normal day with WNTR and EPANET 2.2, holds tank levels and pump states to that day, simulates leaks at every junction in up to 60 sizes, and keeps the largest one that stays under the alarm threshold. The browser repeats the search with EPANET compiled to WebAssembly.

**Results, all simulated.** On the EPANET example Net3 with four sensors, a 10% supply alarm cuts the largest hidden leak from 257 to 69 litres a second with tank levels held, and from 329 to 69 with tanks free to drain. On the noise-free day with tanks held, the hidden leak can be grown to 263 L/s; with demand noise and sensor error, 200 L/s still goes unseen on 9 in 10 days. Sensors at all 29 quiet positions would still miss the worst leak, so a fifth pressure sensor would not catch it.

**Limits.** It is not validated in the field and uses no measured data. Thresholds, layouts and noise levels are assumptions. On the 959-junction KY4 network, the large blind spot (242 L/s) falls to 7 L/s if tanks can drain.

**Potential impact.** A utility with a calibrated model could use this to see what its monitoring cannot, before spending money on sensors.

## Project Demonstration

- Demo video: https://github.com/anishmanchanda/hack-smart-infrastructure/blob/main/media/demo.mp4
- Live demo: https://github.com/anishmanchanda/hack-smart-infrastructure (runs locally with ./run.sh; no hosted version)
- Screenshots: `docs/hidden-leak.png`, `docs/decision.png`, `docs/district.png`, `docs/replay.png` in the repository
- Slides: `deck.html` in the repository

## Source Files

https://github.com/anishmanchanda/hack-smart-infrastructure

Code is under the MIT licence. It includes the Python search, the web page, tests, the network files and the normal and leaking EPANET files in `examples/`.

## Technologies Used

Python 3.12, WNTR 1.5, EPANET 2.2, NumPy, pandas, SciPy, NetworkX, Matplotlib, pytest, TypeScript, React, Vite, Vitest, Testing Library, jsdom, epanet-js (EPANET as WebAssembly), GitHub Actions and Pages.

**Open-source libraries and licences**

- In the final web build: epanet-js (MIT), EPANET 2.2 (US EPA original in the public domain; OWA version MIT), React, React DOM and Scheduler (MIT).
- Build and test: Vite, Vitest, Testing Library, jsdom (MIT), TypeScript (Apache 2.0), pytest (MIT).
- Python search: WNTR (Revised BSD), NumPy, pandas, SciPy, NetworkX (BSD), Matplotlib (BSD-style).
- Recording tools for the repository's screenshots, not needed to run: PyQt6-WebEngine (GPL), FFmpeg (LGPL/GPL).

**Benchmark networks**

- Net1, Net2, Net3: EPANET example networks, copied from WNTR and distributed with it (Revised BSD).
- KY4: one of the public Kentucky network models (University of Kentucky; Jolly et al., "Research database of water distribution system models", J. Water Resour. Plann. Manage., 2014), copied from WNTR and distributed with it (Revised BSD).

**Simulated data and assumptions.** Leaks, demand noise and sensor readings are simulated. Alarm thresholds, sensor layouts, noise levels, water price and days unnoticed are assumptions; none is taken from a cited source.

**AI use.** AI coding agents wrote or helped write the code, tests, documentation and demo material. The tools used were Claude agents (Claude Code), directed by the entrant. AI also helped choose the idea and draft this submission. The video narration is an AI-generated synthetic voice (Kokoro or macOS text to speech).

**Earlier code.** No code from the entrant's earlier repositories is used.

**Prior work.** Leak detection and sensor placement have substantial prior research, and this project does not claim to have invented either. Work consulted:

- K. A. Klise, M. Bynum, D. Moriarty, R. Murray, "A software framework for assessing the resilience of drinking water systems to disasters with an example earthquake case study", Environmental Modelling and Software 95, 420-431, 2017, doi:10.1016/j.envsoft.2017.06.022
- K. A. Klise, B. Nicholson, C. D. Laird, Sensor Placement Optimization using Chama, Sandia Report SAND2017-11472, 2017
- BattLeDIM 2020, S. G. Vrachimis and others, https://github.com/KIOS-Research/BattLeDIM

## Real-World Applications

- **Water utilities:** check what an existing pressure-sensor layout cannot detect, using their own calibrated model.
- **Planning spend:** compare moving a sensor, buying one, or alarming on total supply before paying for hardware.
- **Sustainability:** smaller blind spots mean less treated water, and the energy used to pump it, lost unnoticed. No savings have been measured on a real network.
- **Teaching:** students can replay a hidden leak and check it in EPANET.
