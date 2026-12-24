// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../src/App";
import { wasm } from "../src/engine";
import { replay, scan } from "../src/scan";
import type { Answer, Job } from "../src/worker";

const text = (p: string) => readFileSync(p, "utf8"); // vitest runs in web/

// jsdom has no workers: run the same jobs, with the same real solver, in this process
class LocalWorker {
  onmessage: ((e: { data: Answer }) => void) | null = null;
  postMessage(job: Job) {
    const work = job.kind === "scan"
      ? scan(job.name, job.inp, undefined, { steps: 8, noiseDays: 20 }).then((data): Answer => ({ kind: "scan", data }))
      : replay(job.data, job.junction, job.coeff).then((r): Answer => ({ kind: "replay", replay: r }));
    work.catch((e): Answer => ({ kind: "error", message: e.message })).then((data) => this.onmessage?.({ data }));
  }
  terminate() {}
}

beforeEach(() => {
  wasm.binary = readFileSync("node_modules/epanet-js/dist/engines/v2.2/EpanetEngine.wasm");
  vi.stubGlobal("Worker", LocalWorker);
  vi.stubGlobal("fetch", async (url: string) => ({ ok: true, json: async () => JSON.parse(text(`public/${url}`)) }));
});
afterEach(cleanup);

const saved = JSON.parse(text("public/data/net3.results.json"));
const base = saved.table.find((r: { threshold: number }) => r.threshold === saved.defaultThreshold);

async function reveal() {
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "Reveal the hidden leak" }));
  return user;
}

it("says nothing about where the leak is until it is revealed", async () => {
  render(<App />);
  expect(await screen.findByText("Every sensor reads normal.")).toBeTruthy();
  expect(screen.queryByText(/Leak at/)).toBeNull();
});

it("walks through reveal, replay and moving one sensor", async () => {
  const user = await reveal();
  expect(screen.getByRole("heading", { name: `${base.start.worst.toFixed(1)} L/s leaks here unseen` })).toBeTruthy();
  expect(screen.getByText(`Leak at ${base.start.worst_at}`)).toBeTruthy();

  await user.click(screen.getByRole("button", { name: "Replay in EPANET" }));
  expect(await screen.findByText(/to within 0\.\d mm|to within 1\.\d mm/)).toBeTruthy();

  expect(screen.getByText(/Searching finer than the grid/)).toBeTruthy();

  await user.click(screen.getByRole("button", { name: "Move one sensor to catch the worst" }));
  expect(screen.queryByText(/Searching finer than the grid/)).toBeNull(); // holds for the first layout only
  const { from, to, worst } = base.movedForWorst;
  expect(screen.getByText(`Sensor ${from} moves to junction ${to}.`)).toBeTruthy();
  expect(screen.getByText("The same leak is now caught.")).toBeTruthy();
  const row = screen.getByText("Largest hidden leak").closest("tr")!;
  expect(within(row).getByText(worst.toFixed(1))).toBeTruthy();

  await user.click(screen.getByRole("button", { name: "Undo the move" }));
  expect(screen.getByText(`Leak at ${base.start.worst_at}`)).toBeTruthy();
});

it("rejects unknown sensors and accepts typed ones", async () => {
  const user = await reveal();
  await user.type(screen.getByPlaceholderText(/Junction IDs/), "119, nope");
  await user.click(screen.getByRole("button", { name: "Place sensors" }));
  expect(screen.getByRole("alert").textContent).toContain("nope");
  await user.clear(screen.getByPlaceholderText(/Junction IDs/));
  await user.type(screen.getByPlaceholderText(/Junction IDs/), "119 159");
  await user.click(screen.getByRole("button", { name: "Place sensors" }));
  expect(screen.getByText("Sensor 159")).toBeTruthy();
  expect(screen.queryByText("Sensor 40")).toBeNull();
});

it("shrinks the hidden leak when the inlet meter is on", async () => {
  const user = await reveal();
  await user.click(screen.getByRole("checkbox", { name: /inlet flow meter/ }));
  expect(screen.getByText("Inlet meter")).toBeTruthy();
  expect(screen.queryByRole("heading", { name: new RegExp(base.start.worst.toFixed(1)) })).toBeNull();
});

it("audits an uploaded network and explains a broken one", async () => {
  const user = userEvent.setup();
  render(<App />);
  await screen.findByText("Every sensor reads normal.");
  const input = screen.getByTestId("upload");
  await user.upload(input, new File(["not a network"], "broken.inp"));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/EPANET could not read/));
  await user.upload(input, new File([text("../networks/Net2.inp")], "mine.inp"));
  expect(await screen.findByRole("option", { name: "mine.inp" }, { timeout: 20000 })).toBeTruthy();
  await user.click(await screen.findByRole("button", { name: "Reveal the hidden leak" }));
  expect(screen.getByText(/leaks here unseen/)).toBeTruthy();
});
