import { statfs } from "node:fs/promises";
import type { MacCounters, Reader } from "./metrics.ts";

// Keep two default libuv workers available for local I/O and other collectors.
const active = new Set<string>();
const waiting = new Set<() => void>();
type Capacity = (path: string) => Promise<{ blocks: number; bavail: number }>;

export function volumeReader(mounts: MacCounters["mounts"], target: string, capacity: Capacity = statfs): Reader {
  let cancel: (() => void) | undefined;

  function read() {
    const id = mounts()[target];
    if (typeof id !== "string") return "offline" as const;
    return new Promise<number | "offline">((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error("Volume read timed out")), 3000);
      function finish(error?: Error) {
        clearTimeout(timer);
        waiting.delete(start);
        cancel = undefined;
        if (error) reject(error);
        else resolve("offline");
      }

      function start() {
        if (active.has(target) || (target !== "/" && active.size - Number(active.has("/")) >= 2)) return;
        waiting.delete(start);
        active.add(target);
        void measure();
      }

      async function measure() {
        try {
          if (mounts()[target] !== id) return resolve("offline");
          const { blocks, bavail } = await capacity(target);
          if (mounts()[target] !== id) return resolve("offline");
          if (blocks <= 0) throw new Error("Volume has no reported capacity");
          // APFS shares its free space across the system and data volumes.
          resolve(100 * (1 - Math.max(0, Math.min(bavail, blocks)) / blocks));
        } catch (error) {
          reject(error);
        } finally {
          clearTimeout(timer);
          if (cancel === finish) cancel = undefined;
          // A timed-out statfs still occupies a worker until it actually returns.
          active.delete(target);
          for (const next of waiting) next();
        }
      }

      cancel = finish;
      waiting.add(start);
      start();
    });
  }
  return Object.assign(read, { dispose: () => cancel?.() });
}
