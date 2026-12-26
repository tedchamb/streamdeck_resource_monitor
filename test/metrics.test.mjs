import assert from "node:assert/strict";
import test from "node:test";
import { build } from "plist";
import { Alerts } from "../src/alerts.ts";
import { historyWindow, record } from "../src/history.ts";
import { probeSchedule, refreshPlan } from "../src/refresh.ts";
import { volumeReader } from "../src/volume.ts";
import { colorSettings, pasteColors } from "../src/settings.ts";
import { formatRate, icon, renderKey } from "../src/key.ts";
import {
  cpuPercent, cpuTicks, cpuUsage, makeReader, qualityReader, rates, timeMachineStatus, topApp,
} from "../src/metrics.ts";
import { keyText } from "./key-text.mjs";

test("CPU shows busy time during the interval, not since boot", () => {
  const baseline = { busy: 9000, idle: 1000 };
  assert.equal(cpuPercent(baseline, { busy: 9050, idle: 1150 }), 25);
  assert.equal(cpuPercent(baseline, baseline), "waiting");
  assert.equal(cpuPercent(baseline, { busy: 10, idle: 5 }), "waiting");
});

test("CPU groups use logical core IDs and their own busy and idle totals", () => {
  const core = (user, idle) => ({ times: { user, idle, sys: 0, nice: 0, irq: 0 } });
  const types = ["performance", "efficiency", "performance"];
  const initial = [core(100, 300), core(300, 400), core(200, 300)];
  const current = [core(160, 340), core(310, 490), core(220, 380)];
  const before = cpuTicks(initial, types);
  const after = cpuTicks(current, types);
  assert.equal(cpuPercent(before.performance, after.performance), 40);
  assert.equal(cpuPercent(before.efficiency, after.efficiency), 10);
  assert.equal(cpuPercent(before.all, after.all), 30);
  assert.deepEqual(cpuUsage(before, after, types).cores.map(core => core.usage), [60, 10, 20]);

  const unclassified = cpuTicks(current, []);
  assert.equal(cpuPercent(before.all, unclassified.all), 30);
  assert.equal(cpuPercent(before.efficiency, unclassified.efficiency), "unavailable");
});

test("heatmap groups individual loads without changing logical IDs or coloring stalled cores as idle", () => {
  const cores = [
    { id: 0, group: "efficiency", usage: 91 }, { id: 1, group: "performance", usage: 80 },
    { id: 2, group: "performance", usage: 90 }, { id: 3, group: "efficiency", usage: "waiting" },
  ];
  const render = settings => renderKey("heatmap", settings, [22], undefined, { cores });
  const svg = render({});
  const tiles = [...svg.matchAll(/<rect [^>]*rx="3" fill="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(tiles, ["#59e68c", "#ffdb45", "#ff5555", "#25354a"]);
  assert.equal(keyText(svg), "CPU%P8090E91--");
  assert.equal(keyText(render({ tileLabel: "id" })), "CPUIDP12E03");
  const plain = renderKey("heatmap", {}, [], undefined, { cores: [{ id: 0, usage: 73 }] });
  assert.equal(keyText(plain), "CPU%73");
});

test("unavailable accelerators are distinct from idle hardware", () => {
  assert.equal(makeReader({ gpuPercent: () => 0 }, "gpu", "/")(), 0);
  const missing = { gpuPercent: () => null, createAneEnergyReader: () => null };
  for (const metric of ["gpu", "ane"]) {
    const status = makeReader(missing, metric, "/")();
    assert.equal(status, "unavailable");
    assert.match(renderKey(metric, {}, [], status), />N\/A</);
  }
});

test("Neural Engine power uses elapsed seconds and restarts after an energy counter reset", t => {
  let now = 1000;
  let joules = 200;
  t.mock.method(performance, "now", () => now);
  const read = makeReader({ createAneEnergyReader: () => () => joules }, "ane", "/");
  assert.equal(read(), "waiting");
  now += 2500;
  joules += 3;
  assert.equal(read(), 1.2);
  now += 1000;
  assert.equal(read(), 0);
  now += 1000;
  joules = 1;
  assert.equal(read(), "waiting");
  now += 1000;
  joules = 1.5;
  assert.equal(read(), 0.5);
});

test("top app sums interval CPU across helpers, excluding new, replaced and reset processes", () => {
  const process = (name, seconds) => ({ name, seconds });
  const before = {
    main: process("Editor", 2), helper: process("Editor", 1), other: process("Browser", 900),
    replaced: process("Old", 1), reset: process("Reset", 32),
  };
  const after = {
    main: process("Editor", 3), helper: process("Editor", 2), other: process("Browser", 901.5),
    replaced: process("New", 400), reset: process("Reset", 1), fresh: process("Player", 700),
  };
  assert.deepEqual(topApp(before, after, 2, 4), { app: "Editor", percent: 25 });
  assert.equal(topApp(before, before, 2, 4), "idle");
  assert.equal(topApp({}, after, 2, 4), "waiting");
});

test("a slow Top CPU scan is shared across profile changes without sharing the previous baseline", async t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const scan = Promise.withResolvers();
  const mac = { processTimes: t.mock.fn(() => scan.promise) };
  const first = makeReader(mac, "topcpu", "");
  mac.processTimes.mock.mockImplementationOnce(async () => ({ a: { name: "App", seconds: 0 } }));
  assert.equal(await first(), "waiting");
  now = 500;
  const old = first();
  const replacement = makeReader(mac, "topcpu", "");
  const current = replacement();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(mac.processTimes.mock.callCount(), 2);
  scan.resolve({ a: { name: "App", seconds: 1 } });
  assert.equal((await old).app, "App");
  assert.equal(await current, "waiting");
  mac.processTimes.mock.mockImplementationOnce(async () => { throw new Error("scan failed"); });
  await assert.rejects(replacement(), /scan failed/);
  now = 1000;
  mac.processTimes.mock.mockImplementation(async () => ({ a: { name: "App", seconds: 2 } }));
  assert.equal((await replacement()).app, "App");
  assert.equal(await makeReader(mac, "topcpu", "")(), "waiting");
});

test("key text ignores SVG metadata and keeps escaped labels in display order", () => {
  const svg = `<svg><title>Summary</title><text>TOP CPU</text>
    <text x="72">&lt;1%</text><text>A&amp;B</text></svg>`;
  assert.equal(keyText(svg), "TOPCPU&lt;1%A&amp;B");
});

test("top CPU key escapes application labels and shows small nonzero shares", () => {
  const svg = renderKey("topcpu", {}, [0.3], undefined, { app: "A&B<tool>", percent: 0.3 });
  assert.match(svg, />&lt;1%</);
  assert.match(svg, />A&amp;B&lt;tool&gt;</);
  const long = renderKey("topcpu", {}, [18], undefined, { app: "AnExtremelyLongApplicationName", percent: 18 });
  assert.match(long, /\.\.\.<\/text>/);
});

test("the fastest visible key sets each shared counter's polling deadline", () => {
  const cpu = { lastPoll: 1000 };
  const disk = { lastPoll: 0 };
  const slow = { source: cpu, intervalMs: 5000 };
  const fast = { source: cpu, intervalMs: 500 };
  const other = { source: disk, intervalMs: 2000 };
  assert.deepEqual(refreshPlan([slow, fast, other], 1499), { due: [], next: 1500 });
  assert.deepEqual(refreshPlan([slow, fast, other], 1500), { due: [cpu], next: 2000 });
  cpu.lastPoll = 1500;
  assert.deepEqual(refreshPlan([slow, other], 2000), { due: [disk], next: 4000 });
  assert.deepEqual(refreshPlan([slow], 2000), { due: [], next: 6500 });
  assert.deepEqual(refreshPlan([], 2000), { due: [], next: Infinity });
});

test("idle keys require no timer and nearby deadlines batch without sampling early", () => {
  const idle = { source: { lastPoll: 0, idle: true }, intervalMs: 500 };
  const keys = [0, 5, 10, 11].map(lastPoll => ({ source: { lastPoll }, intervalMs: 1000 }));
  assert.deepEqual(refreshPlan([idle], 5000), { due: [], next: Infinity });
  assert.equal(refreshPlan([idle, ...keys], 500).next, 1010);
  assert.deepEqual(refreshPlan(keys, 1010), { due: keys.slice(0, 3).map(key => key.source), next: 1011 });
  assert.deepEqual(refreshPlan([idle], 1011), { due: [], next: Infinity });
});

test("an outstanding shared scan never consumes the next deadline or blocks unrelated sources", () => {
  const scan = { lastPoll: 0, pending: true };
  const keys = [{ source: scan, intervalMs: 500 }, { source: scan, intervalMs: 60_000 }];
  const other = { source: { lastPoll: 0 }, intervalMs: 1000 };
  assert.deepEqual(refreshPlan(keys, 500), { due: [], next: Infinity });
  assert.deepEqual(refreshPlan([...keys, other], 500), { due: [], next: 1000 });
  scan.pending = false;
  assert.equal(refreshPlan(keys, 499).next, 500);
  assert.deepEqual(refreshPlan(keys, 505), { due: [scan], next: 1005 });
  assert.deepEqual(refreshPlan(keys, 3010), { due: [scan], next: 3510 });
  assert.deepEqual(refreshPlan([], 3010), { due: [], next: Infinity });
});

test("half-second readings still cover an hour and slow readings can sustain alerts", () => {
  const history = [];
  for (let i = 0; i <= 7200; i++) record(history, i === 1 ? 90 : 10, i * 500);
  assert.equal(historyWindow(history, { historyMinutes: 60 }).values[0], 90);
  const alerts = new Alerts();
  const settings = { colorMode: "severity", alertSeconds: 10 };
  alerts.sample(0, undefined, 10000);
  renderKey("cpu", settings, [98], undefined, undefined, alerts);
  alerts.sample(10000, undefined, 10000);
  assert.equal(valueColor(renderKey("cpu", settings, [98], undefined, undefined, alerts)), "#ff5555");
});

test("independent history windows expire peaks by elapsed time without replacing the live value", () => {
  const history = [];
  for (const [age, value] of [[3600, 99], [3599, 95], [900, 90], [300, 70], [60, 40], [2, 30], [1, 20], [0, 10]]) {
    record(history, value, (3600 - age) * 1000);
  }
  for (const [minutes, peak] of [[1, 30], [5, 40], [15, 70], [60, 95]]) {
    const { values } = historyWindow(history, { historyMinutes: minutes });
    assert.equal(Math.max(...values.filter(v => v !== undefined)), peak);
    assert.equal(values.at(-1), 10);
    const svg = renderKey("cpu", { colorMode: "severity" }, values);
    assert.match(svg, />10%</);
    assert.equal(valueColor(svg), "#59e68c");
    assert.doesNotMatch(svg, /NaN|Infinity/);
  }
  assert.deepEqual(historyWindow(history, {}), historyWindow(history, { historyMinutes: 1 }));
});

test("chart styles keep the latest reading separate from peaks and survive view changes", () => {
  const values = [5, 100, 15, 20];
  const draw = graphStyle => renderKey("cpu", { graphStyle }, values);
  assert.equal(draw("area"), renderKey("cpu", {}, values));
  assert.match(draw("area"), /fill-opacity="0.25"/);
  assert.doesNotMatch(draw("line"), /fill-opacity/);
  assert.match(draw("line"), / L134\.0 123\.6/);
  const bars = draw("bars");
  assert.match(bars, /134V123\.6 M[\d.]+ 134V82\.0/);
  assert.match(bars, />20%</);
  assert.equal(renderKey("cpu", { view: "column", graphStyle: "bars" }, values),
    renderKey("cpu", { view: "column" }, values));
});

test("peak hold follows the selected window and scale without changing live readings", () => {
  const history = [];
  record(history, 80, 0);
  record(history, 20, 60000);
  const held = historyWindow(history, { historyMinutes: 5 }).values;
  assert.doesNotMatch(renderKey("cpu", {}, held), /stroke-dasharray/);
  for (const graphStyle of ["area", "line", "bars"]) {
    const svg = renderKey("cpu", { graphStyle, peakHold: true }, held);
    assert.match(svg, /M10 92\.4H134/);
    assert.match(svg, />20%</);
  }
  const expired = historyWindow(history, { historyMinutes: 1 }).values;
  assert.match(renderKey("cpu", { peakHold: true }, expired), /M10 123\.6H134/);
  const column = renderKey("disk", { view: "column", peakHold: true }, [500, 100]);
  assert.match(column, /M101 88\.0H137/);
  assert.doesNotMatch(renderKey("disk", { peakHold: true }, [], "waiting"), /stroke-dasharray/);
});

test("long histories retain brief spikes, while a gap breaks only the affected reading", () => {
  const history = [];
  for (let i = 0; i <= 3600; i++) {
    record(history, { latency: i === 3590 ? "timeout" : 12, jitter: 3, loss: i === 10 ? 95 : 1 }, i * 1000);
  }
  const options = { historyMinutes: 60 };
  const loss = historyWindow(history, { ...options, quality: "loss" });
  assert.equal(loss.values.filter(Number.isFinite).length, 61);
  assert.equal(loss.values[0], 95);
  assert.deepEqual(historyWindow(history, options).values.filter(Number.isFinite), [12, 12]);
  assert.equal(historyWindow(history, { historyMinutes: 7 }).status, "error");
});

test("rates account for elapsed time, hot-plugged devices and reset counters", () => {
  const before = {
    a: { input: 100, output: 500 },
    b: { input: 200, output: 200 },
    removed: { input: 10000, output: 10000 },
  };
  const after = {
    a: { input: 600, output: 750 },
    b: { input: 450, output: 0 },
    added: { input: 10000, output: 10000 },
  };
  assert.deepEqual(rates(before, after, 2.5), { input: 300, output: 100, total: 400 });
});

test("Internet Quality stays off unless a supported destination is selected", () => {
  assert.equal(makeReader({}, "internet", "off")(), "off");
  assert.throws(() => makeReader({}, "internet", "arbitrary"), /Unknown Internet Quality target/);
});

test("Internet Quality uses one native request per sample and recovers from transport errors", async () => {
  const targets = [];
  const mac = { ping(target, done) {
    targets.push(target);
    if (targets.length === 1) done(new Error("No route"));
    else done(null, targets.length === 2 ? null : 18.236);
  } };
  const read = makeReader(mac, "internet", "google");
  await assert.rejects(read(), /No route/);
  assert.equal((await read()).latency, "timeout");
  assert.deepEqual(await read(), { latency: 18.236, jitter: "waiting", loss: 50 });
  assert.equal((await makeReader(mac, "internet", "cloudflare")()).loss, 0);
  assert.deepEqual(targets, ["google", "google", "google", "cloudflare"]);
});

test("ping starts stay separated across shared keys, disappearance and target switches", async t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const starts = [];
  const pending = Promise.withResolvers();
  const key = (target, intervalMs = 1000) => ({
    source: { lastPoll: -Infinity, probe: probeSchedule(target) }, intervalMs,
  });
  function poll(keys) {
    const { due } = refreshPlan(keys, now);
    return Promise.all(due.map(source => {
      source.lastPoll = now;
      return source.probe.run(() => {
        starts.push(now);
        return starts.length === 1 ? pending.promise : Promise.resolve();
      });
    }));
  }

  const first = key("cloudflare");
  const slow = { ...first, intervalMs: 5000 };
  const reading = poll([first, slow]);
  now = 100;
  await poll([slow]);
  assert.equal(refreshPlan([], now).next, Infinity);
  const replacement = key("cloudflare");
  await poll([replacement]);
  now = 1100;
  await poll([replacement]);
  assert.deepEqual(starts, [0]);
  pending.resolve();
  await reading;
  await poll([replacement]);
  now = 1200;
  await poll([key("google")]);
  const back = key("cloudflare");
  await poll([back]);
  assert.equal(refreshPlan([back], now).next, 2100);
  now = 2100;
  await poll([back]);
  now = 10_000;
  await poll([]);
  assert.deepEqual(starts, [0, 1100, 1200, 2100]);
});

test("Internet Quality reports loss over 60 attempts and never treats missed replies as zero latency", async () => {
  const probes = [10, 30, null, 40, 50];
  const read = qualityReader(async () => probes.length ? probes.shift() : 50);
  assert.deepEqual(await read(), { latency: 10, jitter: "waiting", loss: 0 });
  assert.deepEqual(await read(), { latency: 30, jitter: 20, loss: 0 });
  assert.deepEqual(await read(), { latency: "timeout", jitter: "timeout", loss: 100 / 3 });
  await read();
  assert.deepEqual(await read(), { latency: 50, jitter: 15, loss: 20 });
  for (let i = 0; i < 57; i++) await read();
  assert.deepEqual(await read(), { latency: 50, jitter: 10 / 59, loss: 0 });
  assert.match(renderKey("internet", {}, [], "timeout"), /NO REPLY/);
  assert.match(renderKey("internet", { quality: "loss" }, [100 / 60]), />1\.7%</);
});

test("a missing volume never falls back to the filesystem containing its mount point", async () => {
  const read = makeReader({ mounts: () => ({ "/": "root" }) }, "volume", "/Volumes/Unmounted");
  assert.equal(await read(), "offline");
  const svg = renderKey("volume", { volume: "/Volumes/A&B<1>" }, [], "offline");
  assert.match(svg, /A&amp;B&lt;1&gt;/);
  assert.match(svg, /OFFLINE/);
});

test("a stalled mount keeps one worker across reattachment and times out without blocking startup", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const mounts = () => ({ "/": "root", "/Volumes/A": "a", "/Volumes/B": "b", "/Volumes/C": "c" });
  const stalled = Promise.withResolvers();
  const capacity = t.mock.fn(() => stalled.promise);
  const a = volumeReader(mounts, "/Volumes/A", capacity);
  const first = a();
  a.dispose();
  assert.equal(await first, "offline");
  const replacement = volumeReader(mounts, "/Volumes/A", capacity);
  const second = replacement();
  const b = volumeReader(mounts, "/Volumes/B", capacity);
  const other = b();
  const c = volumeReader(mounts, "/Volumes/C", capacity);
  const queued = c();
  c.dispose();
  assert.equal(await queued, "offline");
  const local = async () => ({ blocks: 4, bavail: 3 });
  assert.equal(await volumeReader(mounts, "/", local)(), 25);
  t.mock.timers.tick(3000);
  await assert.rejects(second, /timed out/);
  await assert.rejects(other, /timed out/);
  const retry = volumeReader(mounts, "/Volumes/A", local)();
  stalled.resolve({ blocks: 4, bavail: 0 });
  assert.equal(await retry, 25);
  assert.equal(capacity.mock.callCount(), 2);
});

test("a replacement at the same mount path cannot inherit a late reading", async () => {
  let id = "first";
  const read = volumeReader(() => ({ "/Volumes/Test": id }), "/Volumes/Test", async () => {
    id = "second";
    return { blocks: 10, bavail: 5 };
  });
  assert.equal(await read(), "offline");
  assert.equal(await read(), 50);
});

test("uptime counts whole days and remaining hours, including the day boundary", () => {
  const label = seconds => keyText(renderKey("uptime", {}, [seconds]));
  assert.equal(label(0), "UPTIME0d0hSINCEBOOT");
  assert.equal(label(86399), "UPTIME0d23hSINCEBOOT");
  assert.equal(label(86400), "UPTIME1d0hSINCEBOOT");
  assert.equal(label(3 * 86400 + 5 * 3600 + 59 * 60), "UPTIME3d5hSINCEBOOT");
});

test("Time Machine shows phase changes instead of stale percentages", () => {
  const session = { Running: true, Progress: { Percent: 0.5 } };
  for (const [state, phase] of [
    [{ Running: false }, "idle"],
    [{ BackupPhase: "FindingChanges" }, "preparing"],
    [{ BackupPhase: "ThinningPreBackup" }, "preparing"],
    [{ BackupPhase: "ThinningPostBackup" }, "finishing"],
    [{ BackupPhase: "Copying", Stopping: true }, "stopping"],
  ]) {
    const status = timeMachineStatus(build({ ...session, ...state }));
    assert.equal(status, phase);
    const svg = renderKey("timemachine", {}, [], status);
    assert.ok(svg.includes(phase.toUpperCase()));
    assert.doesNotMatch(svg, /%/);
  }
  assert.throws(() => timeMachineStatus(build({})), /running state/);
});

test("Time Machine uses the system estimate, not the raw byte ratio or phase weight", () => {
  const session = { Running: true, BackupPhase: "Copying", FractionOfProgressBar: 0.9 };
  const percent = timeMachineStatus(build({
    ...session, Progress: { Percent: 0.5, bytes: 1, totalBytes: 100 },
  }));
  assert.equal(percent, 50);
  const svg = renderKey("timemachine", {}, [percent]);
  assert.match(svg, />50%</);
  const widths = [...svg.matchAll(/<rect [^>]*width="([\d.]+)"/g)].map(match => Number(match[1]));
  assert.equal(widths.at(-1), widths.at(-2) / 2);
  assert.equal(timeMachineStatus(build({ ...session, Percent: "0.25" })), 25);
  assert.equal(timeMachineStatus(build({ ...session, Progress: { Percent: 0 } })), 0);
  assert.equal(timeMachineStatus(build({ ...session, Percent: -1 })), "copying");
  assert.equal(timeMachineStatus(build(session)), "copying");
  assert.doesNotMatch(renderKey("timemachine", {}, [99.9]), /100%/);
  assert.match(renderKey("timemachine", {}, [100]), /100%/);
});

test("network arrows follow the selected direction in both views without changing disk icons", () => {
  const path = svg => svg.match(/<path d="([^"]+)"/)[1];
  for (const view of ["chart", "column"]) {
    for (const [direction, name] of [["input", "download"], ["output", "upload"], ["total", "network"]]) {
      assert.equal(path(renderKey("network", { direction, view }, [7100])), path(icon(name, 20)));
      assert.equal(path(renderKey("disk", { direction, view }, [7100])), path(icon("disk", 20)));
    }
  }
  assert.equal(path(renderKey("network", {}, [])), path(icon("network", 20)));
});

test("rate labels stay compact across decimal unit boundaries", () => {
  assert.deepEqual(formatRate(0), ["0", "B/s"]);
  assert.deepEqual(formatRate(999), ["999", "B/s"]);
  assert.deepEqual(formatRate(999_990), ["1.00", "MB/s"]);
  assert.deepEqual(formatRate(12_345_678), ["12.3", "MB/s"]);
});

function valueColor(svg) {
  return svg.match(/<g font-family="[^"]+"[^>]*fill="([^"]+)"/)?.[1];
}

test("swap distinguishes zero from unavailable and uses binary units with thresholds in GiB", () => {
  const read = bytes => makeReader({ swapUsed: () => bytes }, "swap", "/")();
  assert.equal(read(null), "unavailable");
  const render = bytes => renderKey("swap", { colorMode: "severity" }, [read(bytes)]);
  const label = bytes => keyText(render(bytes));
  assert.equal(label(0), "SWAP0B");
  assert.equal(label(512 * 1024 ** 2), "SWAP512MiB");
  assert.equal(label(1.5 * 1024 ** 3), "SWAP1.50GiB");
  assert.equal(valueColor(render(1024 ** 3)), "#59e68c");
  assert.equal(valueColor(render(1024 ** 3 + 1)), "#ffdb45");
  assert.equal(valueColor(render(4 * 1024 ** 3 + 1)), "#ff5555");
});

test("memory pressure uses kernel levels, not RAM usage or percentage thresholds", () => {
  for (const [level, label, color] of [[1, "NORMAL", "#59e68c"], [2, "WARNING", "#ffdb45"], [4, "CRITICAL", "#ff5555"]]) {
    const read = makeReader({ memoryPressure: () => level }, "pressure", "/");
    const svg = renderKey("pressure", {}, [], read());
    assert.ok(svg.includes(`>${label}<`));
    assert.equal(valueColor(svg), color);
    assert.doesNotMatch(svg, /%/);
  }
  assert.equal(valueColor(renderKey("pressure", { warningColor: "#123456" }, [], "warning")), "#123456");
  assert.equal(makeReader({ memoryPressure: () => null }, "pressure", "/")(), "unavailable");
  assert.throws(makeReader({ memoryPressure: () => 3 }, "pressure", "/"), /Unknown memory pressure/);
});

test("fan keys share RPM readings, distinguish stopped from missing, and never substitute another fan", () => {
  const history = [];
  const read = makeReader({ createFanReader: () => ({ read: () => [0, 3850.75, null] }) }, "fan", "");
  record(history, read(), 1000);
  const key = fan => {
    const settings = { fan, colorMode: "severity" };
    const { values, status } = historyWindow(history, settings);
    return renderKey("fan", settings, values, status);
  };
  assert.equal(keyText(key(0)), "FAN3851RPM");
  assert.equal(valueColor(key(0)), "#ffdb45");
  assert.equal(keyText(key(1)), "FAN10RPM");
  assert.match(key(3), />N\/A</);
  assert.match(key(4), />N\/A</);
  record(history, makeReader({ createFanReader: () => ({ read: () => [] }) }, "fan", "")(), 2000);
  assert.match(key(0), />N\/A</);
});

test("fan readings recover without holding the last RPM and release their shared session", t => {
  const dispose = t.mock.fn();
  const readings = [[1000], [null], [], [0, 2500]];
  const createFanReader = t.mock.fn(() => ({ read: () => readings.shift(), dispose }));
  const read = makeReader({ createFanReader }, "fan", "");
  assert.equal(read().fastest, 1000);
  assert.equal(read().fastest, "unavailable");
  assert.equal(read().fastest, "unavailable");
  assert.deepEqual(read(), { fans: [0, 2500], fastest: 2500 });
  read.dispose();
  assert.equal(createFanReader.mock.callCount(), 1);
  assert.equal(dispose.mock.callCount(), 1);
});

test("thermal pressure distinguishes all four system states without inventing a temperature", () => {
  const settings = { seriousColor: "#f79922" };
  const expected = [["NOMINAL", "#59e68c"], ["FAIR", "#ffdb45"], ["SERIOUS", "#f79922"], ["CRITICAL", "#ff5555"]];
  for (const [level, [label, color]] of expected.entries()) {
    const read = makeReader({ thermalState: () => level }, "thermal", "/");
    const svg = renderKey("thermal", settings, [], read());
    assert.equal(keyText(svg), `THERMALPRESSURE${label}`);
    assert.equal(valueColor(svg), color);
  }
  assert.throws(makeReader({ thermalState: () => 4 }, "thermal", "/"), /Unknown thermal state/);
});

test("Neural Engine keys scale to peak power but compare severity in unrounded watts", () => {
  const settings = { colorMode: "severity", warningThreshold: 0.5, criticalThreshold: 1.25 };
  const chart = renderKey("ane", settings, [3, 0.5001]);
  assert.equal(keyText(chart), "ANE500mW");
  assert.equal(valueColor(chart), "#ffdb45");
  const column = renderKey("ane", { ...settings, view: "column" }, [2.5, 1.25]);
  assert.equal(keyText(column), "ANE1.25W");
  assert.equal(valueColor(column), "#ffdb45");
  assert.match(column, /height="46.0"/);
  assert.equal(valueColor(renderKey("ane", settings, [1.2501])), "#ff5555");
});

test("Time Machine uses each status color, including copying without an estimate", () => {
  const settings = {
    colorMode: "status", idleColor: "#aabbcc", preparingColor: "#ffee00", copyingColor: "#22bbff",
    finishingColor: "#44ffaa", stoppingColor: "#ffaa22", errorColor: "#ff6677",
  };
  for (const phase of ["idle", "preparing", "copying", "finishing", "stopping", "error"]) {
    const svg = renderKey("timemachine", settings, [], phase);
    const color = settings[`${phase}Color`];
    assert.equal(valueColor(svg), color);
    assert.ok(svg.includes(`stroke="${color}"`));
    assert.ok(svg.includes(`fill="${color}">BACKUP<`));
  }
  for (const progress of [0, 85, 99, 100]) {
    const svg = renderKey("timemachine", settings, [progress]);
    assert.equal(valueColor(svg), settings.copyingColor);
    assert.match(svg, /fill="#22bbff">COPYING</);
    assert.match(svg, /<rect [^>]*fill="#22bbff"/);
  }
  assert.equal(renderKey("timemachine", settings, [], "waiting"), renderKey("timemachine", {}, [], "waiting"));
});

test("legacy Time Machine severity settings use status colors, not progress thresholds", () => {
  const legacy = { colorMode: "severity", warningThreshold: 10, criticalThreshold: 20, criticalColor: "#ffeeaa" };
  const current = { colorMode: "status" };
  assert.equal(renderKey("timemachine", legacy, [95]), renderKey("timemachine", current, [95]));
  assert.equal(renderKey("timemachine", legacy, [], "idle"), renderKey("timemachine", current, [], "idle"));
  assert.equal(valueColor(renderKey("cpu", legacy, [95])), legacy.criticalColor);
});

test("alert delay times warning and critical independently and recovers immediately", () => {
  const alerts = new Alerts();
  const color = (at, value) => {
    alerts.sample(at);
    const svg = renderKey("cpu", { colorMode: "severity", alertSeconds: 5 }, [value], undefined, undefined, alerts);
    assert.ok(svg.includes(`>${value}%<`));
    return valueColor(svg);
  };
  const green = "#59e68c", yellow = "#ffdb45", red = "#ff5555";
  assert.equal(color(0, 95), green);
  assert.equal(color(1000, 80), green);
  assert.equal(color(2000, 88), green);
  assert.equal(color(4500, 95), green);
  assert.equal(color(6999, 95), green);
  assert.equal(color(7000, 95), yellow);
  assert.equal(color(9499, 95), yellow);
  assert.equal(color(9500, 95), red);
  assert.equal(color(9600, 90), yellow);
  assert.equal(color(9700, 80), green);
});

test("a new top app, a sampling gap and missing heatmap data restart only the applicable delays", () => {
  const alerts = new Alerts();
  const frame = (at, app, second = 99) => {
    alerts.sample(at, app);
    const cores = [{ id: 0, usage: 95 }, { id: 1, usage: second }];
    const svg = renderKey("heatmap", { alertSeconds: 5 }, [95], undefined, { cores }, alerts);
    return [...svg.matchAll(/<rect [^>]*rx="3" fill="([^"]+)"/g)].map(match => match[1]);
  };
  const green = "#59e68c", red = "#ff5555";
  frame(0, "A");
  frame(2500, "A", "waiting");
  assert.deepEqual(frame(5000, "A"), [red, green]);
  assert.deepEqual(frame(6000, "B"), [green, green]);
  frame(8500, "B");
  assert.deepEqual(frame(11000, "B"), [red, red]);
  assert.deepEqual(frame(20000, "B"), [green, green]);
});

test("wide font measurements keep values and units apart without changing the default layout", () => {
  const original = renderKey("network", {}, [7170]);
  assert.equal(renderKey("network", { fontFamily: "Helvetica" }, [7170]), original);
  const widths = Object.fromEntries(Array.from("7.1kB/s0%", ch => [ch, 0.9]));
  const settings = { fontFamily: "Wide & \"Bold\"" };
  const svg = renderKey("network", settings, [7170], undefined, undefined, undefined, widths);
  assert.match(svg, /font-family="Wide &amp; &quot;Bold&quot;"/);
  const runs = [...svg.matchAll(/<text x="([\d.]+)" y="69" font-size="([\d.]+)"[^>]*>([^<]+)</g)];
  const edge = (run, sign) => Number(run[1]) + sign * run[3].length * 0.9 * Number(run[2]) / 2;
  assert.ok(edge(runs[0], 1) < edge(runs[1], -1));
  const column = renderKey("cpu", { ...settings, view: "column" }, [100], undefined, undefined, undefined, widths);
  const size = Number(column.match(/font-size="([\d.]+)">100%</)[1]);
  assert.ok(size * 4 * 0.9 < 100);
});

test("light keys darken bright text without overwriting saved swatches or changing dark mode", () => {
  const fixed = { colorMode: "fixed", fixedColor: "#ffffff" };
  const original = renderKey("cpu", fixed, [48]);
  assert.equal(renderKey("cpu", { ...fixed, theme: "dark" }, [48]), original);
  assert.equal(valueColor(original), "#ffffff");
  const light = renderKey("cpu", { ...fixed, theme: "light", peakHold: true }, [78, 48]);
  assert.notEqual(valueColor(light), "#ffffff");
  assert.match(light, /<rect width="144" height="144" fill="#f6f9ff"/);
  assert.match(light, />48%</);
  assert.equal(valueColor(renderKey("cpu", { theme: "light", colorMode: "fixed", fixedColor: "#124788" }, [48])), "#124788");
  assert.equal(valueColor(renderKey("cpu", fixed, [48])), "#ffffff");
});

test("copying severity colors transfers only matching limits, never the source key's other options", () => {
  const palette = colorSettings("disk", {
    direction: "output", refreshSeconds: 10, colorMode: "severity", alertSeconds: 5,
    warningThreshold: 2.5, criticalThreshold: 8, criticalColor: "#ff0077",
  });
  const source = { metric: "disk", palette };
  const target = { direction: "input", refreshSeconds: 2, view: "column", warningThreshold: 30 };
  const same = { ...target, ...pasteColors("network", target, source).colors };
  assert.equal(same.warningThreshold, 2.5);
  assert.equal(same.criticalThreshold, 8);
  assert.equal(same.direction, "input");
  assert.equal(same.refreshSeconds, 2);
  assert.equal(same.view, "column");
  const different = pasteColors("cpu", target, source);
  assert.match(different.colorNotice, /Kept/);
  assert.equal(different.colors.alertSeconds, 5);
  assert.equal(different.colors.criticalColor, "#ff0077");
  assert.equal("warningThreshold" in different.colors, false);
  assert.equal("criticalThreshold" in different.colors, false);
  assert.ok(pasteColors("uptime", {}, source).error);
});

test("status colors transfer between matching actions but not unrelated status keys", () => {
  const source = { metric: "thermal", palette: colorSettings("thermal", { fairColor: "#123456" }) };
  assert.equal(pasteColors("thermal", {}, source).colors.fairColor, "#123456");
  assert.ok(pasteColors("pressure", {}, source).error);
});

test("severity follows the latest unrounded percentage, strictly above each limit", () => {
  const settings = { colorMode: "severity" };
  const color = value => valueColor(renderKey("cpu", settings, [100, value]));
  assert.equal(color(80), "#59e68c");
  assert.equal(color(80.01), "#ffdb45");
  assert.equal(color(90), "#ffdb45");
  assert.equal(color(90.01), "#ff5555");
  assert.equal(renderKey("cpu", settings, [], "waiting"), renderKey("cpu", {}, [], "waiting"));

  const custom = { ...settings, warningThreshold: 40, criticalThreshold: 60, criticalColor: "#ff3388" };
  const svg = renderKey("memory", custom, [61]);
  assert.equal(valueColor(svg), "#ff3388");
  assert.match(svg, /fill="#ff3388">RAM/);
  assert.match(svg, /<g transform="[^"]+"><path [^>]*stroke="#ff3388"/);
  assert.match(svg, /<path [^>]*fill="#ff3388"/);
});

test("disk and network colors use absolute decimal MB/s, not the graph peak", () => {
  const settings = {
    view: "column", colorMode: "severity", warningThreshold: 0.25, criticalThreshold: 1.5,
    normalColor: "#123456", warningColor: "#abcdef", criticalColor: "#ff3344",
  };
  for (const metric of ["disk", "network"]) {
    assert.equal(valueColor(renderKey(metric, settings, [250_000])), "#123456");
    assert.equal(valueColor(renderKey(metric, settings, [1_500_000])), "#abcdef");
    const spike = renderKey(metric, settings, [100_000_000, 1_500_001]);
    assert.equal(valueColor(spike), "#ff3344");
    assert.match(spike, /<rect [^>]*fill="#ff3344"/);
  }
});

test("invalid saved colors and thresholds show an error without inserting markup", () => {
  const svg = renderKey("volume", { colorMode: "fixed", fixedColor: 'red"/><script/>' }, [10]);
  assert.doesNotMatch(svg, /<script/);
  assert.match(svg, /ERROR/);
  const backup = renderKey("timemachine", { colorMode: "status", copyingColor: 'red"/><script/>' }, [90]);
  assert.doesNotMatch(backup, /<script/);
  assert.match(backup, /ERROR/);
  for (const [warningThreshold, criticalThreshold] of [[90, 90], [60, 50], [-1, 20], [70, 101], [NaN, 90]]) {
    assert.match(renderKey("cpu", { colorMode: "severity", warningThreshold, criticalThreshold }, [85]), /ERROR/);
  }
});
