"""Film the running demo: captions are added to the page and every number comes from the saved results.

    PORT=8000 ./run.sh                                   # in one terminal
    python3.12 -m venv .cache/film-tools                 # once, about 550 MB
    .cache/film-tools/bin/pip install PyQt6-WebEngine
    .cache/film-tools/bin/python tools/film.py http://localhost:8000/     # needs ffmpeg

Writes docs/demo.mp4 and the README screenshots. Not needed to run or test the project.
"""
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
os.environ.setdefault("QTWEBENGINE_DISABLE_SANDBOX", "1")
os.environ.setdefault("QTWEBENGINE_CHROMIUM_FLAGS", "--no-sandbox --disable-gpu --single-process --hide-scrollbars")
from PyQt6.QtCore import QTimer, QUrl  # noqa: E402
from PyQt6.QtWebEngineWidgets import QWebEngineView  # noqa: E402
from PyQt6.QtWidgets import QApplication  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
FRAMES = ROOT / ".cache" / "frames"
W, H = 1360, 860


def load(key):
    return json.loads((ROOT / "web" / "public" / "data" / f"{key}.results.json").read_text())


n, k = load("net3"), load("ky4")
row = next(r for r in n["table"] if r["threshold"] == n["defaultThreshold"])
h, kh = n["headline"], k["headline"]
opt = {o["what"] + str(o["detail"] if o["what"] == "meter" else ""): o for o in n["options"]}
kopt = {o["what"] + str(o["detail"] if o["what"] == "meter" else ""): o for o in k["options"]}
ntanks = next(t for t in n["tanks"] if t["mode"] == "float")
ktanks = next(t for t in k["tanks"] if t["mode"] == "float")
click = "press(%r);"
see = "document.querySelector(%r).scrollIntoView({behavior:'smooth',block:'start'});"

# caption, what to do, seconds, screenshot name
SCENES = [
    (f"A water network with {len(n['start'])} pressure sensors, all reading normal. There is a leak here. None of them can see it.", "", 8, None),
    (f"Junction {h['junction']} can lose {h['exactLimit']:.0f} litres a second before any sensor reaches its {n['defaultThreshold']:.0f} m alarm.",
     click % "Reveal", 9, "hidden-leak"),
    ("Replay runs EPANET, the standard free water simulator, inside the browser and gets the same readings.", click % "Replay", 7, None),
    ("The replay also grows the leak until a sensor notices. Both network files can be downloaded and checked in EPANET.", see % ".replay", 9, "replay"),
    (f"Move one sensor: the average blind spot falls from {row['start']['average']:.0f} to {row['moved']['average']:.0f} L/s, but this leak stays hidden.",
     "window.scrollTo({top:0,behavior:'smooth'});" + click % "Move one sensor", 9, "after-one-move"),
    (f"No move can catch it. Sensors at all {row['allowed']} quiet positions would still miss it.", "", 7, None),
    ("The inlet flow meter can.", click % "Watch the inlet", 6, None),
    (f"The choice for the utility: a 10% inflow alarm cuts the largest hidden leak to {opt['meter0.1']['worst']:.0f} L/s, "
     f"with false alarms on {opt['meter0.1']['false_alarms']:.1%} of normal days. Water price and days are yours to set.",
     see % ".decide", 11, "decision"),
    ("Random, greedy and exhaustive layouts put the result in context.", see % ".compare", 8, "comparison"),
    (f"What it depends on: with tanks free to drain, the average blind spot falls to {ntanks['average']:.0f} L/s, and the worst leak moves to junction {ntanks['worst_at']}.", see % ".robust", 10, None),
    ("Now a district-size network: KY4, 959 junctions, from the public Kentucky set of models.",
     "window.scrollTo({top:0});choose('ky4');", 6, None),
    (f"With tank levels held to a normal day, its 4 sensors would miss {kh['exactLimit']:.0f} L/s at junction {kh['junction']}, more than the whole district uses. "
     f"If the tanks can drain, that falls to {ktanks['worst']:.0f} L/s, so watch tank levels too. "
     f"A 10% inflow alarm also cuts it to {kopt['meter0.1']['worst']:.0f} L/s.",
     click % "Reveal", 14, "district"),
    ("All leaks, noise and readings are simulated. Real use needs a calibrated model of the real network.", "", 7, None),
    ("Before trusting a leak alarm, ask what it cannot see.", "", 5, None),
]
SETUP = """
window.press = t => [...document.querySelectorAll('button')].find(b => b.textContent.includes(t)).click();
window.choose = v => { const s = document.querySelector('select');
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, v);
  s.dispatchEvent(new Event('change', {bubbles: true})); };
const c = document.createElement('div'); c.id = 'caption';
c.style.cssText = 'position:fixed;left:0;right:0;bottom:0;padding:16px 60px;background:#14272e;color:#fff;font:600 22px/1.35 system-ui;text-align:center;z-index:9;min-height:92px;display:grid;place-items:center';
document.body.append(c); document.body.style.paddingBottom = '100px'; 0
"""


def main(url: str):
    shutil.rmtree(FRAMES, ignore_errors=True)
    FRAMES.mkdir(parents=True)
    app = QApplication(sys.argv[:1])
    view = QWebEngineView()
    view.resize(W, H)
    view.show()
    taken: list[tuple[Path, float]] = []
    todo = list(SCENES)

    def frame():
        p = FRAMES / f"{len(taken):05d}.jpg"
        view.grab().save(str(p), "JPG", 92)
        taken.append((p, time.monotonic()))

    clock = QTimer()
    clock.timeout.connect(frame)

    def scene():
        if not todo:
            clock.stop()
            app.quit()
            return
        text, js, seconds, shot = todo.pop(0)
        view.page().runJavaScript(f"document.getElementById('caption').textContent = {json.dumps(text)}; {js} 0")
        if shot:
            QTimer.singleShot(int(seconds * 1000) - 1200, lambda: picture(shot))
        QTimer.singleShot(int(seconds * 1000), scene)

    def picture(name):
        view.page().runJavaScript("document.getElementById('caption').style.visibility = 'hidden'; 0")
        clock.stop()
        QTimer.singleShot(700, lambda: (view.grab().save(str(ROOT / "docs" / f"{name}.png")), view.page().runJavaScript(
            "document.getElementById('caption').style.visibility = ''; 0"), QTimer.singleShot(80, lambda: clock.start(80))))

    def begin():
        view.page().runJavaScript(SETUP)
        QTimer.singleShot(300, lambda: (clock.start(80), scene()))

    view.loadFinished.connect(lambda ok: QTimer.singleShot(1500, begin))
    view.load(QUrl(url))
    app.exec()

    listing = FRAMES / "list.txt"
    gaps = [b[1] - a[1] for a, b in zip(taken, taken[1:])] + [0.1]
    listing.write_text("".join(f"file '{p}'\nduration {g:.3f}\n" for (p, _), g in zip(taken, gaps)))
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(listing), "-vf", "fps=15,format=yuv420p",
                    "-c:v", "libx264", "-crf", "24", "-movflags", "+faststart", str(ROOT / "docs" / "demo.mp4")], check=True)
    print(f"{len(taken)} frames, {sum(gaps):.0f} s -> docs/demo.mp4")


main(sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8000/")
