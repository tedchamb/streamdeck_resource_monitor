import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { on, once } from "node:events";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WebSocketServer } from "ws";
import { beginPress } from "../src/shortcuts.ts";

test("independent taps and holds trigger one action per key at the 700 ms boundary", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const opened = [];
  const open = target => opened.push(target.args);
  const tap = beginPress("network", open);
  const hold = beginPress("cpu", open);
  t.mock.timers.tick(699);
  assert.equal(tap(), "tap");
  assert.deepEqual(opened, []);
  t.mock.timers.tick(1);
  assert.deepEqual(opened, [["-b", "com.apple.ActivityMonitor"]]);
  t.mock.timers.tick(2000);
  assert.equal(hold(), "held");
  assert.equal(opened.length, 1);
});

test("custom and disabled holds leave short taps intact and never open arbitrary targets", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const opened = [];
  const open = target => opened.push(target?.label);
  const custom = beginPress("cpu", open, "storage");
  const disabled = beginPress("timemachine", open, "none");
  const tap = beginPress("gpu", open, "none");
  t.mock.timers.tick(300);
  assert.equal(tap(), "tap");
  t.mock.timers.tick(400);
  assert.equal(custom(), "held");
  assert.equal(disabled(), "held");
  assert.deepEqual(opened, ["Storage settings"]);
  const invalid = beginPress("cpu", open, "constructor");
  t.mock.timers.tick(700);
  assert.equal(invalid(), "held");
  assert.deepEqual(opened, ["Storage settings", undefined]);
});

test("holding a settings key opens its specific pane, not a backup or disk operation", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const [metric, pane] of [
    ["network", "com.apple.Network-Settings.extension"],
    ["internet", "com.apple.Network-Settings.extension"],
    ["volume", "com.apple.settings.Storage"],
    ["timemachine", "com.apple.Time-Machine-Settings.extension"],
  ]) {
    const opened = [];
    const release = beginPress(metric, target => opened.push(target.args));
    t.mock.timers.tick(700);
    assert.equal(release(), "held");
    assert.deepEqual(opened, [[`x-apple.systempreferences:${pane}`]]);
  }
});

function image(message) {
  assert.equal(message.event, "setImage");
  const [type, data] = message.payload.image.split(",");
  assert.equal(type, "data:image/svg+xml;base64");
  const svg = Buffer.from(data, "base64").toString();
  assert.doesNotMatch(svg, /NaN|Infinity|ERROR/);
  return svg;
}

test("bundled plugin serves live, independent keys and stops when hidden", async t => {
  const home = mkdtempSync(join(tmpdir(), "resource-monitor-test-"));
  const folder = "com.tedchamb.resource-monitor.sdPlugin";
  const cwd = join(home, folder);
  cpSync(folder, cwd, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(cwd, "manifest.json"), "utf8"));
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  const signal = AbortSignal.timeout(10000);
  await once(server, "listening", { signal });
  const info = {
    application: { version: "7.1.0", platform: "mac", language: "en" },
    plugin: { uuid: manifest.UUID, version: manifest.Version },
    devices: [{ id: "deck", type: 0, name: "Test", size: { columns: 5, rows: 3 } }],
  };
  const connected = once(server, "connection", { signal });
  const plugin = spawn(process.execPath, [
    manifest.CodePath, "-port", String(server.address().port), "-pluginUUID", "test",
    "-registerEvent", "registerPlugin", "-info", JSON.stringify(info),
  ], { cwd, env: { HOME: home }, stdio: "inherit" });
  t.after(() => {
    if (plugin.exitCode === null) plugin.kill();
    for (const client of server.clients) client.terminate();
    server.close();
    rmSync(home, { recursive: true });
  });

  const [socket] = await connected;
  const messages = on(socket, "message", { signal });
  async function next(event, context) {
    for (;;) {
      const { value: [data] } = await messages.next();
      const message = JSON.parse(data);
      if ((!event || message.event === event) && (!context || message.context === context)) return message;
    }
  }
  const actionId = context => `${manifest.UUID}.${context.split("-")[0]}`;
  function send(event, context, settings = {}) {
    const action = actionId(context);
    const payload = event === "sendToPlugin" ? settings
      : { controller: "Keypad", settings, coordinates: { column: 0, row: 0 }, isInMultiAction: false };
    socket.send(JSON.stringify({ event, action, context, device: "deck", payload }));
  }
  function tap(context) {
    send("keyDown", context);
    send("keyUp", context);
  }

  assert.equal((await next("registerPlugin")).uuid, "test");
  const keys = {
    cpu: [{}, /^CPU\d+%$/],
    "cpu-performance": [{ cores: "performance" }, /^P-CORES(?:\d+%|N\/A)$/],
    "cpu-efficiency": [{ cores: "efficiency" }, /^E-CORES(?:\d+%|N\/A)$/],
    heatmap: [{}, /^CPU%(?:P|E|\d|--)*$/],
    topcpu: [{}, /^TOPCPU(?:(?:\d+|&lt;1)%.+|IDLE)$/],
    gpu: [{}, /^GPU(?:\d+%|N\/A)$/],
    ane: [{ view: "column" }, /^ANE(?:[\d.]+m?W|N\/A)$/],
    memory: [{ theme: "light" }, /^RAM\d+%$/],
    swap: [{}, /^SWAP(?:[\d.]+(?:[KMGT]i)?B|N\/A)$/],
    pressure: [{}, /^MEMORYPRESSURE(?:NORMAL|WARNING|CRITICAL)$|^MEMORYN\/A$/],
    thermal: [{}, /^THERMALPRESSURE(?:NOMINAL|FAIR|SERIOUS|CRITICAL)$/],
    fan: [{}, /^FAN(?:\d+RPM|N\/A)$/],
    disk: [{}, /^DISK[\d.]+[kMGT]?B\/s$/],
    network: [{ direction: "input", historyMinutes: 15, graphStyle: "bars", fontFamily: "Menlo", longPress: "none", colorMode: "fixed", fixedColor: "#39baff" }, /^DOWN[\d.]+[kMGT]?B\/s$/],
    "network-up": [{ direction: "output", view: "column", refreshSeconds: 0.5 }, /^UP[\d.]+[kMGT]?B\/s$/],
    internet: [{}, /^PINGOFF$/],
    volume: [{}, /^STARTUP\d+%$/],
    "volume-missing": [{ volume: "/Volumes/NoSuchTestMount" }, /OFFLINE$/],
    uptime: [{}, /^UPTIME\d+d\d+hSINCEBOOT$/],
    timemachine: [{}, /^BACKUP(IDLE|PREPARING|(?:\d+%)?COPYING|FINISHING|STOPPING)$/],
  };
  assert.deepEqual(new Set(manifest.Actions.map(action => action.UUID)), new Set(Object.keys(keys).map(actionId)));
  for (const [id, [settings]] of Object.entries(keys)) send("willAppear", id, settings);
  const waiting = new Set(Object.keys(keys));
  while (waiting.size) {
    const message = await next("setImage");
    const svg = image(message);
    if (svg.includes(">--<") && !(message.context === "heatmap" && svg.includes("fill-opacity="))) continue;
    assert.match(svg.replace(/<[^>]+>|\s/g, ""), keys[message.context][1]);
    if (message.context === "network") {
      assert.match(svg, /stroke="#39baff"/);
      assert.match(svg, /font-family="Menlo"/);
    }
    if (message.context === "memory") assert.match(svg, /height="144" fill="#f6f9ff"/);
    if (message.context === "network-up") assert.doesNotMatch(svg, /#39baff/);
    waiting.delete(message.context);
  }

  tap("heatmap");
  assert.deepEqual((await next("setSettings", "heatmap")).payload, { tileLabel: "id" });
  const map = image(await next("setImage", "heatmap"));
  assert.match(map, />CPU ID</);
  assert.ok(map.includes("fill-opacity="));

  send("didReceiveSettings", "cpu", { cores: "efficiency" });
  const switched = image(await next("setImage", "cpu"));
  assert.match(switched.replace(/<[^>]+>|\s/g, ""), keys["cpu-efficiency"][1]);
  tap("cpu");
  assert.deepEqual((await next("setSettings", "cpu")).payload, { cores: "efficiency", view: "column" });

  tap("timemachine");
  const refreshed = image(await next(undefined, "timemachine"));
  assert.match(refreshed.replace(/<[^>]+>|\s/g, ""), keys.timemachine[1]);

  tap("network");
  assert.deepEqual((await next("setSettings", "network")).payload, { ...keys.network[0], view: "column" });
  const column = image(await next("setImage", "network"));
  assert.doesNotMatch(column, /<circle/);
  assert.match(column, /<rect [^>]*fill="#39baff"/);
  assert.match(column, /font-family="Menlo"/);
  send("didReceiveSettings", "network-up", { direction: "total", view: "chart", colorMode: "fixed", fixedColor: "#ff7820" });
  const changed = image(await next("setImage", "network-up"));
  assert.match(changed, />NET</);
  assert.match(changed, /<circle/);
  assert.match(changed, /fill="#ff7820"/);

  send("propertyInspectorDidAppear", "network");
  send("sendToPlugin", "network", { request: "fonts" });
  const { fontFamilies } = (await next("sendToPropertyInspector", "network")).payload;
  assert.ok(fontFamilies.includes("Helvetica") && fontFamilies.includes("Menlo"));
  const alternate = fontFamilies.find(family => /^[a-z]+ [a-z]+$/i.test(family));
  assert.ok(alternate);
  send("didReceiveSettings", "uptime", { fontFamily: alternate });
  assert.ok(image(await next("setImage", "uptime")).includes(`font-family="${alternate}"`));
  send("didReceiveSettings", "uptime", { fontFamily: alternate, longPress: "none" });
  send("didReceiveSettings", "uptime", { fontFamily: alternate, longPress: "none", theme: "light" });
  assert.match(image(await next("setImage", "uptime")), /height="144" fill="#f6f9ff"/);
  send("didReceiveSettings", "uptime", { fontFamily: 'Missing"><script/>' });
  const fallback = image(await next("setImage", "uptime"));
  assert.match(fallback, /font-family="Helvetica"/);
  assert.doesNotMatch(fallback, /Missing|<script/);
  send("sendToPlugin", "network", { request: "pasteColors" });
  assert.match((await next("sendToPropertyInspector", "network")).payload.error, /Copy/);
  send("sendToPlugin", "network", { request: "copyColors" });
  assert.match((await next("sendToPropertyInspector", "network")).payload.colorNotice, /copied/);
  send("propertyInspectorDidAppear", "cpu");
  send("sendToPlugin", "cpu", { request: "pasteColors" });
  assert.deepEqual((await next("sendToPropertyInspector", "cpu")).payload.colors, {
    colorMode: "fixed", fixedColor: "#39baff",
  });

  send("propertyInspectorDidAppear", "fan");
  const count = (await next("sendToPropertyInspector", "fan")).payload.fanCount;
  assert.ok(Number.isInteger(count) && count >= 0);
  send("propertyInspectorDidAppear", "volume");
  assert.ok((await next("sendToPropertyInspector", "volume")).payload.volumes.includes("/"));
  const exited = once(plugin, "exit", { signal });
  for (const id of Object.keys(keys)) send("willDisappear", id);
  socket.close();
  assert.equal((await exited)[0], 0);
});
