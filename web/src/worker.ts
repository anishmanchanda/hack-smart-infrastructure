import { replay, scan } from "./scan";
import type { Replay, ScanData } from "./types";

export type Job =
  | { kind: "scan"; name: string; inp: string }
  | { kind: "replay"; data: ScanData; junction: string; size: number; sensors: string[]; threshold: number; meter: number | null };
export type Answer =
  | { kind: "progress"; share: number }
  | { kind: "scan"; data: ScanData }
  | { kind: "replay"; replay: Replay }
  | { kind: "error"; message: string };

const post = (a: Answer) => postMessage(a);
onmessage = async ({ data: job }: MessageEvent<Job>) => {
  try {
    if (job.kind === "scan") post({ kind: "scan", data: await scan(job.name, job.inp, (share) => post({ kind: "progress", share })) });
    else post({ kind: "replay", replay: await replay(job.data, job.junction, job.size, job.sensors, job.threshold, job.meter) });
  } catch (e) {
    post({ kind: "error", message: e instanceof Error ? e.message : String(e) });
  }
};
