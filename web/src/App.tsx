import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Hours from "./Hours";
import NetworkMap, { colour, type Shade } from "./Map";
import { leakingInp } from "./inp";
import { mulberry } from "./random";
import { Audit, options } from "./search";
import type { Layout, Option, Replay, Results, Row, ScanData } from "./types";
import type { Answer, Job } from "./worker";

const BUILT_IN = { net3: "Net3, EPANET example (91 junctions)", ky4: "KY4, Kentucky district (959 junctions)", net1: "Net1, EPANET example (9 junctions)" };
type Key = keyof typeof BUILT_IN;
type Leak = { junction: string; size: number };
type Move = { from: string; to: string; before: Layout; after: Layout };

const num = (x: number, d = 1) => x.toLocaleString("en", { minimumFractionDigits: d, maximumFractionDigits: d });
const pct = (x: number, d = 1) => `${num(x * 100, d)}%`;
const list = (a: string[]) => (a.length < 2 ? a.join("") : `${a.slice(0, -1).join(", ")} and ${a[a.length - 1]}`);

function download(name: string, text: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function runJob(job: Job, onProgress: (share: number) => void = () => {}) {
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  const done = new Promise<Answer>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<Answer>) => {
      if (data.kind === "progress") return onProgress(data.share);
      worker.terminate();
      if (data.kind === "error") reject(new Error(data.message)); else resolve(data);
    };
    worker.onerror = (e) => { worker.terminate(); reject(new Error(e.message || "The simulation could not start in this browser.")); };
  });
  worker.postMessage(job);
  return { done, cancel: () => worker.terminate() };
}

export default function App() {
  const [source, setSource] = useState<Key | "own">("net3");
  const [data, setData] = useState<ScanData | null>(null);
  const [results, setResults] = useState<Results | null>(null);
  const [error, setError] = useState("");
  const [scanning, setScanning] = useState<{ name: string; share: number } | null>(null);
  const cancel = useRef<() => void>(() => {});
  const file = useRef<HTMLInputElement>(null);

  const load = useCallback(async (key: Key) => {
    setError(""); setSource(key); setData(null); setResults(null);
    try {
      const get = async (f: string) => {
        const r = await fetch(`./data/${f}.json`);
        if (!r.ok) throw new Error(`Could not load ${f}.json (${r.status}).`);
        return r.json();
      };
      const [d, r] = await Promise.all([get(key), get(`${key}.results`)]);
      setData(d); setResults(r);
    } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { void load("net3"); }, [load]);

  const upload = async (f: File | undefined) => {
    if (!f) return;
    setError("");
    if (f.size > 2_000_000) return setError("That file is over 2 MB. Use the Python command in the README for large models.");
    setScanning({ name: f.name, share: 0 });
    try {
      const job = runJob({ kind: "scan", name: f.name, inp: await f.text() }, (share) => setScanning({ name: f.name, share }));
      cancel.current = () => { job.cancel(); setScanning(null); };
      const a = await job.done;
      if (a.kind === "scan") { setSource("own"); setResults(null); setData(a.data); }
    } catch (e) { setError((e as Error).message); }
    setScanning(null);
  };

  return (
    <>
      <header className="top">
        <div>
          <h1>Blind Leak</h1>
          <p>Finds the leak your pressure sensors would miss, how big it can get, and what to do about it.</p>
        </div>
        <div className="pick">
          <label>Network
            <select value={source} onChange={(e) => e.target.value !== "own" && void load(e.target.value as Key)}>
              {Object.entries(BUILT_IN).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              {source === "own" && <option value="own">{data?.name}</option>}
            </select>
          </label>
          <button onClick={() => file.current?.click()} disabled={!!scanning}>Audit your own .inp</button>
          <input ref={file} type="file" accept=".inp,.txt" hidden data-testid="upload"
            onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ""; }} />
        </div>
      </header>
      {error && <p className="error" role="alert">{error}</p>}
      {scanning && (
        <div className="scanning" role="status">
          <span>Simulating leaks in {scanning.name}. The file stays in this browser.</span>
          <progress value={scanning.share} max={1} />
          <button onClick={() => cancel.current()}>Cancel</button>
        </div>
      )}
      {data ? <Study key={data.name + data.junctions.length} data={data} results={results} /> : !error && <p className="loading">Loading the network…</p>}
    </>
  );
}

function Study({ data, results }: { data: ScanData; results: Results | null }) {
  const start = useMemo(() => results?.start ?? data.even, [data, results]);
  const [threshold, setThreshold] = useState(results?.defaultThreshold ?? 1);
  const [meterOn, setMeterOn] = useState(false);
  const [share, setShare] = useState(0.1);
  const [price, setPrice] = useState(0.5);
  const [days, setDays] = useState(30);
  const [sensors, setSensors] = useState(start);
  const [revealed, setRevealed] = useState(false);
  const [pinned, setPinned] = useState<Leak | null>(null); // null follows the worst leak of the current layout
  const [move, setMove] = useState<Move | null>(null);
  const [replay, setReplay] = useState<{ leak: Leak; setup: string; r: Replay } | null>(null);
  const [hour, setHour] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [view, setView] = useState<"hidden" | "drop">("hidden");
  const [typed, setTyped] = useState("");
  const [typeError, setTypeError] = useState("");

  const audit = useMemo(() => new Audit(data, threshold, meterOn ? share : null), [data, threshold, meterOn, share]);
  const at = useMemo(() => audit.index(sensors), [audit, sensors]);
  const layout = useMemo(() => audit.describe(at), [audit, at]);
  const flows = useMemo(() => audit.flows(at), [audit, at]);
  const worstLeak: Leak = { junction: layout.worst_at, size: audit.sizeHidden(audit.ids.indexOf(layout.worst_at), at) };
  const leak = pinned ?? worstLeak;
  const lj = audit.ids.indexOf(leak.junction);
  const exists = leak.size >= 0;
  const leakFlow = exists ? data.leak[lj][leak.size] : 0;
  const readings = sensors.map((id, i) => ({ id, drop: exists ? data.drop[lj][leak.size][at[i]] / 1000 : 0 }));
  const meterTrips = audit.meter !== null && leakFlow >= audit.meter;
  const alarms = readings.filter((r) => Math.round(r.drop * 1000) >= audit.limit).map((r) => r.id);
  const hidden = exists && !alarms.length && !meterTrips;
  const live = replay && replay.leak.junction === leak.junction && replay.leak.size === leak.size ? replay.r : null;

  useEffect(() => {
    if (!playing || !live) return;
    if (hour >= live.hours) { setPlaying(false); return; }
    const t = setTimeout(() => setHour((h) => h + 1), 130);
    return () => clearTimeout(t);
  }, [playing, hour, live]);

  // The true limit belongs to one leak and one set of alarms
  const setup = `${sensors.join()}|${threshold}|${audit.meter}`;
  const saved = results?.headline;
  const isHeadline = !!saved && !meterOn && threshold === results!.defaultThreshold && saved.junction === leak.junction
    && saved.size === leak.size && sensors.join() === start.join();
  const savedExact = !meterOn && threshold === results?.defaultThreshold && !(pinned && leak.size !== worstLeak.size)
    ? Object.values(results.exact).find((e) => e.sensors.join() === sensors.join()) : undefined;
  const limit = live && replay!.setup === setup && replay!.r.limit.ends !== "none" ? replay!.r.limit.leak : isHeadline ? saved.exactLimit
    : savedExact?.worst_at === leak.junction ? savedExact.worst : null;
  // What a sensor at every quiet position would still miss: no move can beat this
  const floor = useMemo(() => (audit.allowed.length ? audit.describe(audit.allowed) : null), [audit]);

  const forget = () => { setMove(null); setPinned(null); setPicked(null); setFailed(""); };
  const change = (next: string[]) => { forget(); setSensors(next); };

  const doMove = () => {
    const base = move ? audit.index(move.before.sensors) : at;
    const before = audit.describe(base), m = audit.moveOne(base);
    if (!m) { setFailed("No single move helps at this threshold."); return; }
    const next = base.map((p) => (p === m[0] ? m[1] : p));
    const was: Leak = move && pinned ? pinned : leak;
    setFailed(""); setPicked(null); setView("hidden");
    setMove({ from: audit.positions[m[0]], to: audit.positions[m[1]], before, after: audit.describe(next) });
    setPinned(was); // keep looking at the same leak
    setSensors(next.map((p) => audit.positions[p]));
  };

  const watchMeter = () => { setFailed(""); setPicked(null); setPinned(leak); setMeterOn(true); };

  const doReplay = async () => {
    setBusy(true); setFailed("");
    try {
      const a = await runJob({ kind: "replay", data, junction: leak.junction, size: leak.size, sensors, threshold, meter: audit.meter }).done;
      if (a.kind === "replay") { setReplay({ leak, setup, r: a.replay }); setHour(0); setView("drop"); setPlaying(true); }
    } catch (e) { setFailed(`Replay failed: ${(e as Error).message}`); }
    setBusy(false);
  };

  const applyTyped = () => {
    const ids = [...new Set(typed.split(/[\s,;]+/).filter(Boolean))];
    const unknown = ids.filter((i) => !audit.positions.includes(i));
    if (!ids.length) return setTypeError("Type at least one junction ID.");
    if (ids.length > 12) return setTypeError("Use at most 12 sensors.");
    if (unknown.length) return setTypeError(`No sensor can go here: ${unknown.slice(0, 5).join(", ")}`);
    setTypeError(""); change(ids);
  };

  const series = live ? sensors.map((id) => {
    const c = audit.ids.indexOf(id);
    return { id, drop: live.normal.map((r, h) => r[c] - live.leaking[h][c]) };
  }) : [];
  // Largest gap between the fresh run and the saved scan, over every junction
  const gap = live ? Math.max(...audit.positions.map((id, p) => { const c = audit.ids.indexOf(id); return     Math.abs(Math.max(...live.normal.map((r, h) => r[c] - live.leaking[h][c])) * 1000 - data.drop[lj][leak.size][p]); })) : 0;

  // Junctions beside a tank hide any leak at all; keep them from washing out the colours
  const top = useMemo(() => Math.max(layout.worst, 1), [layout]);
  const shade = useMemo(() => {
    if (!revealed) return null;
    if (view === "drop" && live) {
      return new Map<string, Shade>(audit.ids.map((id, c) => {
        const d = live.normal[hour][c] - live.leaking[hour][c];
        return [id, { value: d / (threshold * 1.5), label: `pressure drop ${num(d, 2)} m at ${hour}:00` }];
      }));
    }
    return new Map<string, Shade>(audit.ids.map((id, j) => [id, { value: flows[j] / top, label: `a leak of ${num(flows[j])} L/s here stays hidden` }]));
  }, [revealed, view, live, hour, audit, flows, top, threshold]);

  const unseen = audit.unseen.map((j) => audit.ids[j]);
  const row = results?.table.find((r) => Math.abs(r.threshold - threshold) < 1e-9);
  const canWatch = !!picked && audit.positions.includes(picked);
  const share1 = (hidden ? limit ?? leakFlow : leakFlow) / data.flow;
  const draining = results?.tanks?.find((t) => t.mode === "float");
  const at1 = num(limit ?? leakFlow, 0);

  return (
    <main>
      <section className="stage">
        <div className="mapbox">
          <NetworkMap geometry={data.geometry} sensors={sensors} usable={new Set(audit.ids)} unseen={new Set(unseen)}
            alarmed={new Set(revealed ? alarms : [])} leak={revealed && exists ? leak.junction : null} shade={shade} ramp={view === "drop" && live ? "drop" : "hidden"}
            picked={picked} onPick={(id) => { if (revealed) setPicked(id === picked ? null : id); }} />
          <div className="legend">
            <span><i className="key-sensor" /> Pressure sensor</span>
            {revealed && <>
              <span><i className="ramp" style={{ background: `linear-gradient(90deg, ${colour(view === "drop" && live ? "drop" : "hidden", 0)}, ${colour(view === "drop" && live ? "drop" : "hidden", 1)})` }} />
                {view === "drop" && live ? `Pressure drop at ${hour}:00, 0 to ${num(threshold * 1.5, 2)} m` : `Largest leak hidden at each junction, 0 to ${num(top, 0)} L/s`}</span>
              {live && <button className="link-button" onClick={() => setView(view === "drop" ? "hidden" : "drop")}>
                Show {view === "drop" ? "blind spots" : "pressure drop"}</button>}
            </>}
          </div>
          {picked && (
            <div className="picked-bar" role="status">
              <span><b>Junction {picked}</b>: a leak of up to {num(flows[audit.ids.indexOf(picked)])} L/s stays hidden here.
                {canWatch && !audit.allowed.includes(audit.positions.indexOf(picked)) && ` A sensor here would raise false alarms on ${pct(audit.falseRate[audit.positions.indexOf(picked)])} of normal days.`}
                {!canWatch && " Not one of the candidate sensor positions."}</span>
              <button onClick={() => { const j = audit.ids.indexOf(picked), size = audit.sizeHidden(j, at); if (size >= 0) { setPinned({ junction: picked, size }); setPicked(null); } }}
                disabled={audit.sizeHidden(audit.ids.indexOf(picked), at) < 0}>Hide a leak here</button>
              {sensors.includes(picked)
                ? <button disabled={sensors.length < 2} onClick={() => change(sensors.filter((s) => s !== picked))}>Remove sensor</button>
                : <button disabled={!canWatch || sensors.length >= 12} onClick={() => change([...sensors, picked])}>Add a sensor</button>}
            </div>
          )}
        </div>

        <aside className="panel">
          {!revealed ? (
            <>
              <h2>Every sensor reads normal.</h2>
              <p className="lead">{sensors.length} pressure sensors watch this network. None has reached its {num(threshold, 2)} m alarm. There is a leak here, and none of them can see it.</p>
              <button className="primary" onClick={() => setRevealed(true)}>Reveal the hidden leak</button>
              <p className="note">{results ? "Simulated leak in a public example network, not a real utility." : "Simulated leak in the file you chose."}</p>
            </>
          ) : (
            <>
              {exists ? <>
                <h2 className={hidden ? "" : "caught"}>
                  <span className="big">{hidden ? at1 : num(leakFlow, 0)}</span> L/s {hidden ? (limit === null ? "or more leaks unseen" : "can leak unseen") : "is now caught"}
                </h2>
                <p className="lead">
                  Junction {leak.junction} could lose {share1 > 1.5 ? `${num(share1)} times` : `${pct(share1, 0)} of`} the network's mean flow, or {num((hidden ? limit ?? leakFlow : leakFlow) * 86.4, 0)} m³ a day.{" "}
                  {hidden ? `Every sensor stays below the ${num(threshold, 2)} m alarm.`
                    : meterTrips && !alarms.length ? "The inlet meter catches it." : `Sensor ${list(alarms)} passes the ${num(threshold, 2)} m threshold.`}
                </p>
                {isHeadline && <p className="lead">On noisy days too, up to <b>{num(saved.missedMost, 0)} L/s</b> here goes unseen 9 days in 10.</p>}
                {hidden && leakFlow > data.flow && <p className="note">That is more than all customers use together, so a supply meter would show it at once. Pressure alone does not.</p>}
                {isHeadline && draining && <p className="note">Assumes tank levels stay at their normal-day values. With tanks free to drain, {num(draining.atHeadline, 0)} L/s stays hidden here and the worst leak is {num(draining.worst, 0)} L/s at junction {draining.worst_at}.</p>}
              </> : <><h2>Nothing hidden here</h2><p className="lead">Even the smallest leak tried is caught with these settings.</p></>}

              <div className="strip" aria-label="Largest pressure drop at each sensor">
                {readings.map((r) => {
                  // While the day plays, fill the bar with the largest drop so far
                  const c = audit.ids.indexOf(r.id);
                  const now = live && playing ? Math.max(0, ...live.normal.slice(0, hour + 1).map((n, h) => n[c] - live.leaking[h][c])) : r.drop;
                  const over = Math.round(r.drop * 1000) >= audit.limit;
                  return (
                    <div key={r.id} className={`reading${over ? " over" : ""}`}>
                      <span>Sensor {r.id}</span>
                      <div className="bar"><i style={{ width: `${Math.min(100, (now / threshold) * 80)}%` }} /><b /></div>
                      <span className="value">{num(r.drop, 3)} m</span>
                    </div>
                  );
                })}
                {audit.meter !== null && (
                  <div className={`reading${meterTrips ? " over" : ""}`}>
                    <span>Inlet meter</span>
                    <div className="bar"><i style={{ width: `${Math.min(100, (leakFlow / audit.meter) * 80)}%` }} /><b /></div>
                    <span className="value">+{num(leakFlow, 0)} L/s</span>
                  </div>
                )}
                <p className="note">Largest drop against a normal day, for a {num(leakFlow)} L/s leak{hidden && limit !== null && limit > leakFlow + 0.05 ? `, the simulated size just below the ${at1} L/s limit` : ""}. The line marks the alarm.</p>
              </div>

              <div className="actions">
                <button className="primary" onClick={() => void doReplay()} disabled={busy || !exists}>{busy ? "Running EPANET…" : "Replay in EPANET"}</button>
                <button onClick={doMove}>Move one sensor</button>
                {!meterOn && <button onClick={watchMeter}>Watch the inlet flow meter too</button>}
              </div>
              {failed && <p className="error" role="alert">{failed}</p>}

              {move && (
                <div className="moved" role="status">
                  <p><b>Sensor {move.from} moves to junction {move.to}.</b>{" "}
                    {pinned && (alarms.length || meterTrips ? `The same leak is now caught${alarms.length ? "" : " by the inlet meter"}.` : "The same leak is still hidden, but the average blind spot shrinks.")}</p>
                  {hidden && floor && leak.junction === floor.worst_at && move.after.worst <= floor.worst + 0.001 &&
                    <p><b>No sensor move can catch it.</b> Even a sensor at all {audit.allowed.length} quiet positions would miss {num(floor.worst, 0)} L/s here. The inlet meter can see it.</p>}
                  <table>
                    <thead><tr><th>L/s</th><th>Before</th><th>After</th></tr></thead>
                    <tbody>
                      <tr><td>Largest hidden leak</td><td>{num(move.before.worst)}</td><td>{num(move.after.worst)}</td></tr>
                      <tr><td>Average over all junctions</td><td>{num(move.before.average)}</td><td>{num(move.after.average)}</td></tr>
                      </tbody>
                  </table>
                  {pinned && <button className="link-button" onClick={() => setPinned(null)}>Show the new worst leak, at junction {layout.worst_at}</button>}
                  <button className="link-button" onClick={() => change(move.before.sensors)}>Undo the move</button>
                </div>
              )}
              {pinned && !move && <button className="link-button" onClick={() => setPinned(null)}>Back to the worst hidden leak</button>}
            </>
          )}
        </aside>
      </section>

      {revealed && live && (
        <section className="replay">
          <div>
            <h2>Replayed from scratch in your browser</h2>
            <p>EPANET 2.2 ran the normal and the leaking network in {num(live.ms, 0)} ms. Pressure at all {audit.positions.length} {data.positions ? "sensor positions" : "junctions"} matches the {results ? "saved Python" : "earlier"} result to within {num(Math.max(gap, 0.1), 1)} mm. Leak flow in this run: {num(live.leak, 2)} L/s.</p>
            {replay!.setup === setup && live.limit.ends !== "none" && hidden && <p>Growing the leak step by step, it reaches <b>{num(live.limit.leak)} L/s</b> before {
              { sensor: "a sensor passes its alarm", meter: "the inlet meter trips", network: "pressure in the network fails" }[live.limit.ends]}.</p>}
            <p>Check it outside this page: open both files in EPANET and compare pressure at the sensors.</p>
            <div className="actions row">
              <button onClick={() => download("normal.inp", data.locked)}>Download normal .inp</button>
              <button onClick={() => download(`leak-at-${leak.junction}.inp`, leakingInp(data.locked, leak.junction, data.coeff[lj][leak.size]))}>Download leaking .inp</button>
              <button onClick={() => { setHour(0); setView("drop"); setPlaying(true); }}>Play again</button>
            </div>
          </div>
          <Hours series={series} threshold={threshold} hour={hour} onHour={(h) => { setPlaying(false); setHour(h); setView("drop"); }} />
        </section>
      )}

      {revealed && <>
        <section className="controls">
          <h2>Change the assumptions</h2>
          <div className="grid">
            <label>Alarm threshold: <b>{num(threshold, 2)} m</b>
              <input type="range" min={0.5} max={2} step={0.05} value={threshold} onChange={(e) => { forget(); setThreshold(+e.target.value); }} />
              <span className="note">These sensors raise a false alarm on {pct(layout.false_alarms)} of {data.noise.length} generated leak-free days{meterOn ? ", meter included" : ""}.</span>
            </label>
            <div>
              <label className="check"><input type="checkbox" checked={meterOn} onChange={(e) => { forget(); setMeterOn(e.target.checked); }} /> Also watch the inlet flow meter</label>
              <label>Alarm when inflow rises by <b>{pct(share, 0)}</b>
                <input type="range" min={0.03} max={0.15} step={0.01} value={share} disabled={!meterOn} onChange={(e) => { forget(); setShare(+e.target.value); }} />
              </label>
              <span className="note">Compares the day's total supply, inflow plus water drawn from tanks, with a normal day.</span>
            </div>
            <form onSubmit={(e) => { e.preventDefault(); applyTyped(); }}>
              <label>Sensors at <b>{sensors.join(", ")}</b>
                <input type="text" value={typed} placeholder="Junction IDs, e.g. 123, 601" onChange={(e) => setTyped(e.target.value)} />
              </label>
              <div className="actions row"><button>Place sensors</button><button type="button" onClick={() => { setTypeError(""); change(start); }}>Reset layout</button></div>
              {typeError && <p className="error" role="alert">{typeError}</p>}
              <span className="note">Or click a junction on the map.</span>
            </form>
          </div>
        </section>
        <Decide data={data} results={results} start={start} threshold={threshold} price={price} days={days} setPrice={setPrice} setDays={setDays} />
        <Compare results={results} audit={audit} start={start} row={row} threshold={threshold} meterOn={meterOn} />
        <Robust results={results} />
        <Limits data={data} unseen={unseen} atCap={layout.at_cap} />
      </>}
      <footer>
        Leaks, demand noise and sensor readings are simulated. Built-in networks: EPANET examples and the KY4 model of the Kentucky dataset, as distributed with WNTR. Solver: EPANET 2.2 through WNTR and epanet-js.
      </footer>
    </main>
  );
}

const money = (x: number) => `$${num(x, 0)}`;

/** The same leak problem as a choice: what each action would leave hidden, in water and money. */
function Decide({ data, results, start, threshold, price, days, setPrice, setDays }: {
  data: ScanData; results: Results | null; start: string[]; threshold: number; price: number; days: number;
  setPrice(v: number): void; setDays(v: number): void;
}) {
  const rows = useMemo(() => (results && threshold === results.defaultThreshold ? results.options : options(data, start, threshold)),
    [data, results, start, threshold]);
  const name = (o: Option) => ({
    keep: "Keep the starting layout", move: `Move sensor ${(o.detail as string[])?.[0]} to ${(o.detail as string[])?.[1]}`,
    add: `Buy a sensor for junction ${o.detail}`, meter: `Alarm when inflow rises ${pct(Number(o.detail), 0)}`,
  })[o.what];
  const lost = (flow: number) => flow * 86.4 * days;
  const quiet = rows.filter((o) => o.what !== "keep" && o.false_alarms <= 0.01);
  const best = quiet.length ? quiet.reduce((a, b) => (b.worst < a.worst || (b.worst === a.worst && b.average < a.average) ? b : a)) : null;
  const helps = best && best.worst < rows[0].worst;
  return (
    <section className="decide">
      <h2>What should the utility do?</h2>
      <p>{best && helps
        ? <><b>{name(best)}.</b> It cuts the largest hidden leak from {num(rows[0].worst, 0)} to {num(best.worst, 0)} L/s, and false alarms stay at {pct(best.false_alarms)} of normal days.</>
        : "No option here cuts the largest hidden leak while keeping false alarms at 1% of days or fewer."}</p>
      <div className="scroll"><table>
        <thead><tr><th>Action</th><th>Largest hidden leak</th><th>Water lost in {days} days</th><th>Cost of that water</th><th>Average hidden leak</th><th>False alarms, share of days</th></tr></thead>
        <tbody>{rows.map((o) => (
          <tr key={o.what + String(o.detail)} className={helps && o === best ? "current" : ""}>
            <td>{name(o)}</td><td>{num(o.worst)} L/s</td><td>{num(lost(o.worst), 0)} m³</td><td>{money(lost(o.worst) * price)}</td>
            <td>{num(o.average)} L/s</td><td>{pct(o.false_alarms)}</td>
          </tr>))}</tbody>
      </table></div>
      <div className="assume">
        <label>Water costs, $ per m³ <input type="number" min={0} max={20} step={0.1} value={price} onChange={(e) => setPrice(Math.max(0, +e.target.value))} /></label>
        <label>Days until someone notices <input type="number" min={1} max={365} step={1} value={days} onChange={(e) => setDays(Math.min(365, Math.max(1, Math.round(+e.target.value))))} /></label>
        <span className="note">Both are assumptions. Put in your own figures. The meter rows keep the starting sensors and count inflow plus water drawn from tanks.</span>
      </div>
    </section>
  );
}

/** How far the result depends on the starting layout, on noise and on the tank assumption. */
function Robust({ results }: { results: Results | null }) {
  if (!results) return null;
  const { randomStarts: q, tanks, naive, naiveExact, headline } = results;
  const modes = { held: "Held to the normal day (used here)", float: "Tanks free to drain, pumps on schedule", free: "Tanks and pumps both free" };
  return (
    <section className="robust">
      <h2>Does it depend on our choices?</h2>
      <ul>
        {"draws" in q && <li><b>Starting layout.</b> From {q.draws} random quiet layouts, one move cuts the average by {pct(q.averageCut.p50, 0)} in the middle case ({pct(q.averageCut.p05, 0)} to {pct(q.averageCut.p95, 0)} for the middle 90%). For the largest hidden leak the cut is {pct(q.worstCut.p50, 0)} ({pct(q.worstCut.p05, 0)} to {pct(q.worstCut.p95, 0)}).</li>}
        {naiveExact && naive.moved && <li><b>A careless layout.</b> Even spacing that ignores tanks picks {list(naive.sensors)}. Sensor 40 sits beside a tank and reads nothing. That layout hides {num(naiveExact.worst, 0)} L/s at junction {naiveExact.worst_at}, and moving one sensor cuts its average by {pct(1 - naive.moved.average / naive.average, 0)}.</li>}
        <li><b>Noise.</b> On generated days with normal demand swings and sensor error, the headline leak of {num(headline.leak, 0)} L/s trips an alarm on {pct(headline.noisyAlarm, 0)} of {headline.noisyDays} days, because it sits close to the threshold. A leak of {num(headline.missedHalf, 0)} L/s is missed on at least half of them, and {num(headline.missedMost, 0)} L/s on at least 9 in 10. Everywhere else on this page, "hidden" means hidden on the noise-free day.</li>
      </ul>
      {tanks && <>
        <h3>Tank and pump assumption</h3>
        <p>The same sensors under {tanks.length === 3 ? "three" : "two"} treatments. Each gets the lowest alarm threshold that keeps false alarms at 1% of days or fewer.</p>
        <div className="scroll"><table>
          <thead><tr><th>Tanks and pumps</th><th>Threshold needed</th><th>Average hidden leak</th><th>After one move</th><th>Hidden at {headline.junction}</th><th>Largest hidden leak</th></tr></thead>
          <tbody>{tanks.map((t) => <tr key={t.mode}><td>{modes[t.mode]}</td><td>{num(t.threshold, 2)} m</td><td>{num(t.average)} L/s</td><td>{num(t.movedAverage)} L/s</td><td>{num(t.atHeadline)} L/s</td><td>{num(t.worst)} L/s at {t.worst_at}</td></tr>)}</tbody>
        </table></div>
        <p className="note">Letting tanks drain exposes more leaks on average, so the averages on this page are on the high side. A model that is only fed the measured tank levels lets the tank hide the leak, so compare tank levels with a normal day too.{tanks.length === 3 && " Letting pumps switch freely hides far more, because switching times move and swamp the leak signal."}</p>
      </>}
    </section>
  );
}

function Compare({ results, audit, start, row, threshold, meterOn }: {
  results: Results | null; audit: Audit; start: string[]; row?: Row; threshold: number; meterOn: boolean;
}) {
  // Off the saved thresholds, or with a visitor's own file, work the comparison out here
  const liveRow = useMemo(() => {
    if (row && !meterOn) return null;
    const s = audit.index(start), k = s.length, enough = audit.allowed.length >= k;
    const m = audit.moveOne(s);
    const r = enough ? audit.random(k, mulberry(7), 200) : null;
    return {
      start: audit.describe(s), moved: m && audit.describe(s.map((p) => (p === m[0] ? m[1] : p))),
      greedy: enough ? audit.describe(audit.greedy(k)) : null, best: null,
      random: r && { draws: 200, median: r[100], p05: r[10], p95: r[189] },
    };
  }, [audit, start, row, meterOn]);
  const r = liveRow ?? row!;
  const full = 1.1 * Math.max(r.random?.p95 ?? 0, ...[r.start, r.moved, r.greedy].map((l) => l?.average ?? 0));
  const scale = (v: number) => `${(v / full) * 100}%`;
  const bars: [string, string, Layout | null][] = [
    ["Starting layout", "spread evenly, away from tanks", r.start],
    ["After one move", "same number of sensors", r.moved],
    ["Greedy", "best position added one at a time", r.greedy],
    ...(r.best ? [["Best quiet layout", `all ${num(r.best.tried, 0)} layouts tried`, r.best] as [string, string, Layout]] : []),
  ];
  return (
    <section className="compare">
      <h2>How good can {start.length} sensors get?</h2>
      <p>Average, over all junctions, of the largest leak that stays hidden there. Lower is better. Threshold {num(threshold, 2)} m{meterOn ? ", with the inlet meter" : ""}.</p>
      <div className="bars">
        {bars.map(([name, how, l]) => (
          <div key={name} className="barrow">
            <span><b>{name}</b><small>{how}</small></span>
            {l ? <><div className="track"><i style={{ width: scale(l.average) }} /></div><span className="value">{num(l.average)} L/s</span></>
              : <><span className="note">{name === "After one move" ? "No single move helps" : "Too few quiet positions"}</span><span /></>}
          </div>
        ))}
        {r.random && (
          <div className="barrow">
            <span><b>Random</b><small>{r.random.draws} draws, 5th to 95th percentile</small></span>
            <div className="track"><i className="range" style={{ left: scale(r.random.p05), width: scale(r.random.p95 - r.random.p05) }} /><i className="mid" style={{ left: scale(r.random.median) }} /></div>
            <span className="value">{num(r.random.median)} L/s</span>
          </div>
        )}
      </div>
      <p className="note">New positions, greedy, random and best may only use junctions that stay quiet on 99% of generated normal days. The starting layout is the same at every threshold: spread evenly over junctions that are quiet at 1 m and not beside a tank. At lower thresholds it can break the quiet rule, so it can beat "best" there.</p>
      {results && (
        <details open>
          <summary>Does it hold at other thresholds?</summary>
          <div className="scroll"><table>
            <thead><tr><th>Threshold</th><th>False alarms, start</th><th>Start</th><th>One move</th><th>Greedy</th><th>Best</th><th>Random median</th><th>Largest hidden leak, start</th><th>Largest, sensors at every quiet position</th></tr></thead>
            <tbody>{results.table.map((t) => (
              <tr key={t.threshold} className={t === row && !meterOn ? "current" : ""}>
                <td>{num(t.threshold, 2)} m</td><td>{pct(t.start.false_alarms)}</td><td>{num(t.start.average)}</td><td>{t.moved ? num(t.moved.average) : "none"}</td>
                <td>{t.greedy ? num(t.greedy.average) : "n/a"}</td><td>{t.best ? num(t.best.average) : "n/a"}</td><td>{t.random ? num(t.random.median) : "n/a"}</td>
                <td>{num(t.start.worst)}</td><td>{t.everywhere ? num(t.everywhere.worst) : "n/a"}</td>
              </tr>))}</tbody>
          </table></div>
          <p className="note">Pressure sensors only, L/s. "None" means no single move helps; "n/a" means too few quiet positions.</p>
        </details>
      )}
    </section>
  );
}

function Limits({ data, unseen, atCap }: { data: ScanData; unseen: string[]; atCap: number }) {
  return (
    <section className="limits">
      <h2>What this does not show</h2>
      <ul>
        <li><b>Not field-validated.</b> These are public models and simulated leaks. Using this on a real system needs a calibrated model of it.</li>
        <li><b>Leaks are tried in {data.sizes.length} sizes</b>, from 1% to {pct(data.cap / data.flow, 0)} of mean flow, so averages read slightly low. At {atCap} of {data.junctions.length} junctions even the largest size tried stays hidden. Replay bisects the true limit of the leak on screen.</li>
        <li><b>{unseen.length ? `${unseen.length} junction${unseen.length > 1 ? "s" : ""} cannot be watched` : "Every junction can be watched"}</b>{unseen.length
          ? ` from any quiet position at this threshold: ${unseen.slice(0, 12).join(", ")}${unseen.length > 12 ? " and more" : ""}. They count in the average but not in "largest hidden leak", which no move could improve. Beside a tank, watch the tank level instead.`
          : " from some quiet position at this threshold."}</li>
        <li><b>Tank levels and pump states are held to a recorded normal day</b>, as if the utility fed them to its model. A sensor beside a tank therefore sees almost nothing, and the starting layout avoids those spots. This copy stays within {num(Math.max(1, Math.ceil(data.lockError * 1000)), 0)} mm of the original network's pressure on a normal day.</li>
        <li><b>The alarm rule is an assumption:</b> one hourly reading at or past the threshold. Noise is generated, not measured: demand varies 3% across the network each day and 10% per junction each hour, and each reading has a 0.1 m error (standard deviations).</li>
        <li><b>One leak at a time</b>, running all day.</li>
      </ul>
    </section>
  );
}
