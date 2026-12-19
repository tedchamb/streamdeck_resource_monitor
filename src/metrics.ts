import { execFile } from "node:child_process";
import { statfs } from "node:fs/promises";
import { cpus, totalmem, uptime, type CpuInfo } from "node:os";
import { promisify } from "node:util";
import { parse } from "plist";
import type { CoreGroup, SourceMetric } from "./settings.ts";

const execFileAsync = promisify(execFile);

type Bytes = { input: number; output: number };
type Counters = Record<string, Bytes>;
type Rates = Bytes & { total: number };
type Ticks = { busy: number; idle: number };
type CoreTypes = (Exclude<CoreGroup, "all"> | undefined)[];
type Load = number | "waiting" | "unavailable";
export type CoreLoad = { id: number; group: CoreTypes[number]; usage: Load };
type CpuUsage = Record<CoreGroup, Load> & { cores: CoreLoad[] };
type ProcessTimes = Record<string, { name: string; seconds: number }>;
type TopApp = { app: string; percent: number };
type Quality = { latency: number | "timeout"; jitter: number | "waiting" | "timeout"; loss: number };
type FanSpeeds = { fans: (number | null)[]; fastest: number | "unavailable" };
export type Sample = number | Rates | CpuUsage | TopApp | Quality | FanSpeeds;
type BackupPhase = "idle" | "preparing" | "copying" | "finishing" | "stopping";
export const memoryLevels = ["normal", "warning", "critical"] as const;
export const thermalLevels = ["nominal", "fair", "serious", "critical"] as const;
export type Status = "waiting" | "unavailable" | "offline" | "error" | "off" | "timeout" | BackupPhase
  | (typeof memoryLevels)[number] | (typeof thermalLevels)[number];
export type Reader = () => Sample | Status | Promise<Sample | Status>;

export type MacCounters = {
  cpuCoreTypes(): CoreTypes;
  processTimes(): Promise<ProcessTimes>;
  gpuPercent(): number | null;
  createAneEnergyReader(): (() => number) | null;
  memoryUsed(): number;
  swapUsed(): number | null;
  memoryPressure(): number | null;
  thermalState(): number;
  fanSpeeds(): (number | null)[];
  disk(): Counters;
  network(): Counters;
  fontFamilies(): string[];
  fontWidths(family: string): Record<string, number>;
  mounts(): string[];
};

export function cpuTicks(cores: CpuInfo[], types: CoreTypes) {
  if (!cores.length) throw new Error("No CPU counters available");
  const totals: Partial<Record<CoreGroup, Ticks>> = {};
  const individual: Ticks[] = [];
  function add(group: CoreGroup, busy: number, idle: number) {
    const sum = totals[group] ??= { busy: 0, idle: 0 };
    sum.busy += busy;
    sum.idle += idle;
  }
  for (const [i, { times }] of cores.entries()) {
    const busy = times.user + times.nice + times.sys + times.irq;
    individual.push({ busy, idle: times.idle });
    add("all", busy, times.idle);
    const type = types[i];
    if (type) add(type, busy, times.idle);
  }
  return { ...totals, individual };
}

export function cpuPercent(before: Ticks | undefined, after: Ticks | undefined): Load {
  if (!before || !after) return "unavailable";
  const busy = after.busy - before.busy;
  const idle = after.idle - before.idle;
  if (busy < 0 || idle < 0 || busy + idle === 0) return "waiting";
  return (100 * busy) / (busy + idle);
}

export function cpuUsage(before: ReturnType<typeof cpuTicks>, after: ReturnType<typeof cpuTicks>, types: CoreTypes): CpuUsage {
  return {
    all: cpuPercent(before.all, after.all),
    performance: cpuPercent(before.performance, after.performance),
    efficiency: cpuPercent(before.efficiency, after.efficiency),
    cores: after.individual.map((ticks, id) => ({
      id, group: types[id], usage: cpuPercent(before.individual[id], ticks),
    })),
  };
}

export function topApp(before: ProcessTimes, after: ProcessTimes, seconds: number, cpuCount: number): TopApp | "idle" | "waiting" {
  const totals = new Map<string, number>();
  for (const [id, current] of Object.entries(after)) {
    const previous = before[id];
    if (!previous || previous.name !== current.name || current.seconds < previous.seconds) continue;
    const used = current.seconds - previous.seconds;
    totals.set(current.name, (totals.get(current.name) ?? 0) + used);
  }
  if (!totals.size) return "waiting";
  let app = "";
  let peak = 0;
  for (const [name, used] of totals) {
    if (used > peak) {
      app = name;
      peak = used;
    }
  }
  if (!peak) return "idle";
  return { app, percent: Math.min(100, 100 * peak / (seconds * cpuCount)) };
}

export function rates(before: Counters, after: Counters, seconds: number): Rates {
  let input = 0;
  let output = 0;
  // Difference per device first: plugging in a drive must not add its lifetime I/O.
  for (const [id, current] of Object.entries(after)) {
    const previous = before[id];
    if (!previous) continue;
    input += Math.max(0, current.input - previous.input);
    output += Math.max(0, current.output - previous.output);
  }
  return { input: input / seconds, output: output / seconds, total: (input + output) / seconds };
}

function delta<T>(read: () => T, compare: (a: T, b: T, seconds: number) => Sample | Status): Reader {
  let last: { at: number; counters: T } | undefined;
  return () => {
    const previous = last;
    last = { at: performance.now(), counters: read() };
    if (!previous || last.at <= previous.at) return "waiting";
    return compare(previous.counters, last.counters, (last.at - previous.at) / 1000);
  };
}

export function timeMachineStatus(xml: string): number | BackupPhase {
  const session = parse(xml);
  if (!session || typeof session !== "object" || !("Running" in session)) {
    throw new Error("Missing Time Machine running state");
  }
  const { Running, Stopping, BackupPhase, Progress, Percent } = session;
  if (Running === false || Running === 0) return "idle";
  if (Running !== true && Running !== 1) throw new Error("Invalid Time Machine running state");
  if (Stopping === true || Stopping === 1 || BackupPhase === "Stopping") return "stopping";

  switch (BackupPhase) {
    case "Finishing":
    case "Finalizing":
    case "ThinningPostBackup":
    case "UnmountingBackupVol":
    case "UnmountingBackupVolume":
      return "finishing";
    case "Copying":
      break;
    default:
      return "preparing";
  }

  // Older versions put Percent at the top level. Byte counts need not track this estimate.
  const nested = Progress && typeof Progress === "object" && "Percent" in Progress ? Progress.Percent : undefined;
  for (const field of [nested, Percent]) {
    const fraction = typeof field === "string" && field.trim() ? Number(field) : field;
    if (typeof fraction === "number" && fraction >= 0 && fraction <= 1) return 100 * fraction;
  }
  return "copying";
}

export function pingTime(stdout: string): number {
  const match = stdout.match(/min\/avg\/max\/stddev = [\d.]+\/(\d+(?:\.\d+)?)\//);
  if (!match) throw new Error("Missing round-trip time in ping output");
  return Number(match[1]);
}

async function ping(address: "1.1.1.1" | "8.8.8.8"): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync("/sbin/ping", ["-n", "-q", "-c", "1", "-t", "1", address], {
      timeout: 2000, env: { LC_ALL: "C" },
    });
    return pingTime(stdout);
  } catch (error) {
    // macOS ping exits with 2 when the echo request got no reply.
    if (error instanceof Error && "code" in error && error.code === 2) return null;
    throw error;
  }
}

export function qualityReader(probe: () => Promise<number | null>): Reader {
  const samples: (number | null)[] = [];
  return async (): Promise<Quality> => {
    const latency = await probe();
    samples.push(latency);
    if (samples.length > 60) samples.shift();
    let lost = 0;
    let difference = 0;
    let pairs = 0;
    let previous: number | null = null;
    for (const sample of samples) {
      if (sample === null) lost++;
      else if (previous !== null) {
        difference += Math.abs(sample - previous);
        pairs++;
      }
      previous = sample;
    }
    return {
      latency: latency ?? "timeout",
      jitter: latency === null ? "timeout" : pairs ? difference / pairs : "waiting",
      loss: 100 * lost / samples.length,
    };
  };
}

// A profile switch can create a new reader before the previous scan completes.
let pendingScan: Promise<ProcessTimes> | undefined;

export function makeReader(mac: MacCounters, metric: SourceMetric, target: string): Reader {
  switch (metric) {
    case "cpu": {
      const types = mac.cpuCoreTypes();
      return delta(() => cpuTicks(cpus(), types), (before, after) => cpuUsage(before, after, types));
    }
    case "topcpu": {
      const count = cpus().length;
      if (!count) throw new Error("No logical CPUs available");
      let last: { at: number; counters: ProcessTimes } | undefined;
      return async () => {
        pendingScan ??= mac.processTimes().finally(() => { pendingScan = undefined; });
        const counters = await pendingScan;
        const previous = last;
        last = { at: performance.now(), counters };
        if (!previous || last.at <= previous.at) return "waiting";
        return topApp(previous.counters, counters, (last.at - previous.at) / 1000, count);
      };
    }
    case "gpu":
      return () => mac.gpuPercent() ?? "unavailable";
    case "ane": {
      const joules = mac.createAneEnergyReader();
      if (!joules) return () => "unavailable";
      return delta(joules, (before, after, seconds) => after < before ? "waiting" : (after - before) / seconds);
    }
    case "memory":
      return () => Math.min(100, (100 * mac.memoryUsed()) / totalmem());
    case "swap":
      return () => {
        const bytes = mac.swapUsed();
        return bytes === null ? "unavailable" : bytes / 1024 ** 3;
      };
    case "pressure":
      return () => {
        // The kernel returns DISPATCH_MEMORYPRESSURE flags, not a percentage.
        const level = mac.memoryPressure();
        switch (level) {
          case null: return "unavailable";
          case 1: return "normal";
          case 2: return "warning";
          case 4: return "critical";
          default: throw new Error(`Unknown memory pressure level: ${level}`);
        }
      };
    case "thermal":
      return () => {
        const level = mac.thermalState();
        const state = thermalLevels[level];
        if (!state) throw new Error(`Unknown thermal state: ${level}`);
        return state;
      };
    case "fan":
      return (): FanSpeeds => {
        const fans = mac.fanSpeeds();
        const available = fans.filter(speed => speed !== null);
        return { fans, fastest: available.length ? Math.max(...available) : "unavailable" };
      };
    case "disk":
      return delta(mac.disk, rates);
    case "network":
      return delta(mac.network, rates);
    case "internet":
      if (target === "off") return () => "off";
      if (target === "cloudflare") return qualityReader(() => ping("1.1.1.1"));
      if (target === "google") return qualityReader(() => ping("8.8.8.8"));
      throw new Error("Unknown Internet Quality target");
    case "uptime":
      return uptime;
    case "timemachine":
      return async () => {
        const { stdout } = await execFileAsync("/usr/bin/tmutil", ["status", "-X"], { timeout: 4000 });
        return timeMachineStatus(stdout);
      };
    case "volume":
      return async () => {
        if (!mac.mounts().includes(target)) return "offline";
        const { blocks, bavail } = await statfs(target);
        if (blocks <= 0) throw new Error("Volume has no reported capacity");
        // APFS shares its free space across the system and data volumes.
        return 100 * (1 - Math.max(0, Math.min(bavail, blocks)) / blocks);
      };
  }
}
