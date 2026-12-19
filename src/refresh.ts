import type { Metric } from "./settings.ts";

export const refreshSeconds = [0.5, 1, 2, 5, 10, 30, 60] as const;

export function defaultRefresh(metric: Metric) {
  return metric === "uptime" ? 60 : metric === "timemachine" ? 5 : 1;
}

export function refreshOptions(metric: Metric) {
  const minimum = metric === "timemachine" || metric === "uptime" ? 5 : metric === "internet" ? 1 : 0.5;
  return refreshSeconds.filter(seconds => seconds >= minimum);
}

// Only the timing survives a profile change, not the old key's readings.
export class ProbeSchedule {
  next = -Infinity;

  async run<T>(read: () => T) {
    const result = read();
    const next = performance.now() + 1000;
    this.next = Infinity;
    try {
      return await result;
    } finally {
      this.next = next;
    }
  }
}

const probes = { cloudflare: new ProbeSchedule(), google: new ProbeSchedule() };

export function probeSchedule(target: string) {
  return target === "cloudflare" || target === "google" ? probes[target] : undefined;
}

// A source is read only once, even when several keys become due together.
export function refreshPlan<T extends { lastPoll: number; pending?: boolean; probe?: ProbeSchedule | undefined }>(
  displays: Iterable<{ source: T; intervalMs: number }>, now: number,
) {
  const intervals = new Map<T, number>();
  for (const { source, intervalMs } of displays) {
    intervals.set(source, Math.min(intervals.get(source) ?? Infinity, intervalMs));
  }
  const due: T[] = [];
  let next = Infinity;
  for (const [source, interval] of intervals) {
    if (source.pending) continue;
    const deadline = Math.max(source.lastPoll + interval, source.probe?.next ?? -Infinity);
    if (deadline <= now) due.push(source);
    next = Math.min(next, deadline <= now ? now + interval : deadline);
  }
  return { due, next };
}
