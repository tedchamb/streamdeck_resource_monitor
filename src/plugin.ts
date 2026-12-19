import { execFile } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import streamDeck, {
  SingletonAction,
  type DidReceiveSettingsEvent,
  type KeyAction,
  type KeyDownEvent,
  type KeyUpEvent,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";
import { Alerts } from "./alerts.ts";
import { historyWindow, record, type HistoryEntry } from "./history.ts";
import { renderKey } from "./key.ts";
import { makeReader, type MacCounters, type Reader, type Sample, type Status } from "./metrics.ts";
import { defaultRefresh, probeSchedule, refreshOptions, refreshPlan, type ProbeSchedule } from "./refresh.ts";
import {
  colorSettings, defaultFont, metrics, pasteColors, refreshOnPress, type ColorPreset, type Metric, type Settings, type SourceMetric,
} from "./settings.ts";
import { beginPress } from "./shortcuts.ts";

const mac: MacCounters = require("./macos.node");

type Source = {
  metric: SourceMetric;
  target: string;
  read?: Reader;
  history: HistoryEntry[];
  latest?: Sample;
  status: Status | undefined;
  pending: boolean;
  idle?: boolean;
  forceDraw?: boolean;
  lastPoll: number;
  probe: ProbeSchedule | undefined;
};

type Display = {
  metric: Metric;
  action: KeyAction<Settings>;
  settings: Settings;
  source: Source;
  alerts: Alerts;
  intervalMs: number;
  nextDraw: number;
  fontWidths: Record<string, number> | undefined;
  image?: string;
  endPress?: ReturnType<typeof beginPress>;
};

const visible = new Map<string, Display>();
let timer: NodeJS.Timeout | undefined;
let copiedColors: ColorPreset | undefined;
let fonts: Set<string> | undefined;

function loadFonts() {
  try {
    fonts = new Set(mac.fontFamilies());
    return fonts;
  } catch (error) {
    streamDeck.logger.error("Could not list installed fonts", error);
    return undefined;
  }
}

function measureFont(family = defaultFont) {
  if (family === defaultFont) return undefined;
  if (!(fonts ?? loadFonts())?.has(family)) {
    streamDeck.logger.warn("Selected font is unavailable; using Helvetica");
    return undefined;
  }
  try {
    return mac.fontWidths(family);
  } catch (error) {
    streamDeck.logger.error("Could not measure the selected font; using Helvetica", error);
    return undefined;
  }
}

function draw(display: Display) {
  const { action, source, settings } = display;
  const { values, status } = historyWindow(source.history, settings);
  const latest = source.latest;
  const entry = source.history.at(-1);
  if (source.status || status || !entry) display.alerts.reset();
  else display.alerts.sample(entry.at, typeof latest === "object" && "app" in latest ? latest.app : undefined, display.intervalMs);
  const appearance = !display.fontWidths && settings.fontFamily !== undefined && settings.fontFamily !== defaultFont
    ? { ...settings, fontFamily: defaultFont } : settings;
  const svg = renderKey(display.metric, appearance, values, source.status ?? status, latest, display.alerts, display.fontWidths);
  if (svg === display.image) return;
  display.image = svg;
  action.setImage(`data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`).catch(error => {
    delete display.image;
    streamDeck.logger.error("Could not update key image", error);
  });
}

async function sample(source: Source, at: number, force = false) {
  if (force) source.forceDraw = true;
  if (source.pending) return;
  source.lastPoll = at;
  let value: Sample | Status;
  try {
    source.read ??= makeReader(mac, source.metric, source.target);
    const reading = source.probe ? source.probe.run(source.read) : source.read();
    if (reading instanceof Promise) {
      source.pending = true;
      value = await reading;
    } else {
      value = reading;
    }
  } catch (error) {
    if (source.status !== "error") streamDeck.logger.error(`Could not read ${source.metric}`, error);
    value = "error";
  }

  if (typeof value === "string") {
    source.status = value;
    source.idle = value === "off" || (source.metric === "ane" && value === "unavailable");
    delete source.latest;
    source.history.length = 0;
  } else {
    source.status = undefined;
    source.latest = value;
    if (refreshOnPress(source.metric)) source.history.length = 0;
    record(source.history, value, performance.now());
  }
  for (const display of visible.values()) {
    if (display.source !== source || (!source.forceDraw && at < display.nextDraw)) continue;
    display.nextDraw = value === "waiting" ? 0 : at + display.intervalMs;
    draw(display);
  }
  source.forceDraw = false;
  // Re-arm after slow reads, including a probe whose key has been replaced.
  if (source.pending) {
    source.pending = false;
    schedule();
  }
}

function schedule() {
  clearTimeout(timer);
  const now = performance.now();
  let { due, next } = refreshPlan(visible.values(), now);
  for (const source of due) void sample(source, now);
  if (due.some(source => source.idle || source.pending)) next = refreshPlan(visible.values(), now).next;
  if (Number.isFinite(next)) {
    timer = setTimeout(schedule, Math.max(1, Math.ceil(next - performance.now()))).unref();
  } else {
    timer = undefined;
  }
}

function unwatch(id: string) {
  const display = visible.get(id);
  if (!display) return;
  display.endPress?.();
  visible.delete(id);
  if (![...visible.values()].some(key => key.source === display.source)) display.source.read?.dispose?.();
}

function watch(metric: Metric, action: KeyAction<Settings>, settings: Settings, current?: Display) {
  const sourceMetric = metric === "heatmap" ? "cpu" : metric;
  const target = metric === "volume" ? settings.volume ?? "/" : metric === "internet" ? settings.probe ?? "off" : "";
  const shared = Array.from(visible.values()).find(key => key.source.metric === sourceMetric && key.source.target === target);
  const prior = visible.get(action.id);
  if (prior && shared?.source === prior.source) {
    prior.endPress?.();
    delete prior.endPress;
  } else {
    unwatch(action.id);
    current = undefined;
  }
  if (current) {
    const { longPress: oldShortcut, ...before } = current.settings;
    const { longPress: newShortcut, ...after } = settings;
    if (isDeepStrictEqual(before, after)) {
      current.settings = settings;
      if (!current.image) draw(current);
      return;
    }
  }
  const source: Source = shared?.source ?? {
    metric: sourceMetric, target, history: [], status: "waiting", pending: false, lastPoll: -Infinity,
    probe: sourceMetric === "internet" ? probeSchedule(target) : undefined,
  };
  let seconds = settings.refreshSeconds ?? defaultRefresh(metric);
  if (!refreshOptions(metric).includes(seconds)) {
    streamDeck.logger.warn(`Invalid refresh interval for ${metric}; using the default`);
    seconds = defaultRefresh(metric);
  }
  const intervalMs = seconds * 1000;
  const nextDraw = source.status === "waiting" ? 0 : source.lastPoll + intervalMs;
  const display = Object.assign(current ?? {}, {
    metric, action, settings, source, alerts: new Alerts(), intervalMs, nextDraw,
    fontWidths: current?.fontWidths && current.settings.fontFamily === settings.fontFamily
      ? current.fontWidths : measureFont(settings.fontFamily),
  });
  visible.set(action.id, display);
  draw(display);
  schedule();
}

class ResourceAction extends SingletonAction<Settings> {
  override readonly manifestId: string;
  readonly metric: Metric;

  constructor(metric: Metric) {
    super();
    this.metric = metric;
    this.manifestId = `com.tedchamb.resource-monitor.${metric}`;
  }

  override onWillAppear({ action, payload }: WillAppearEvent<Settings>) {
    if (action.isKey()) watch(this.metric, action, payload.settings);
  }

  override onWillDisappear({ action }: WillDisappearEvent<Settings>) {
    unwatch(action.id);
    schedule();
  }

  override onDidReceiveSettings({ action, payload }: DidReceiveSettingsEvent<Settings>) {
    const current = visible.get(action.id);
    if (action.isKey() && current) watch(this.metric, action, payload.settings, current);
  }

  override onKeyDown({ action }: KeyDownEvent<Settings>) {
    const display = visible.get(action.id);
    if (!display || display.endPress) return;
    display.endPress = beginPress(this.metric, target => {
      if (!target) {
        streamDeck.logger.error("Unknown long-press action. Reselect the shortcut in the key settings.");
        action.showAlert().catch(cause => streamDeck.logger.error("Could not display shortcut alert", cause));
        return;
      }
      const { label, args } = target;
      execFile("/usr/bin/open", args, { timeout: 5000 }, error => {
        if (!error) return;
        streamDeck.logger.error(`Could not open ${label}`, error);
        action.showAlert().catch(cause => streamDeck.logger.error("Could not display shortcut alert", cause));
      });
    }, display.settings.longPress);
  }

  override async onKeyUp({ action }: KeyUpEvent<Settings>) {
    const display = visible.get(action.id);
    if (!display?.endPress) return;
    const press = display.endPress();
    delete display.endPress;
    if (press === "held") return;
    if (refreshOnPress(this.metric)) {
      delete display.image;
      return sample(display.source, performance.now(), true);
    }
    const settings: Settings = { ...display.settings };
    if (this.metric === "heatmap") settings.tileLabel = settings.tileLabel === "id" ? "usage" : "id";
    else settings.view = settings.view === "column" ? "chart" : "column";
    await action.setSettings(settings);
    display.settings = settings;
    draw(display);
  }
}

function sendVolumes() {
  let volumes: string[];
  try {
    volumes = Object.keys(mac.mounts()).sort();
  } catch (error) {
    streamDeck.logger.error("Could not list mounted volumes", error);
    return streamDeck.ui.sendToPropertyInspector({ error: "Could not list mounted volumes." });
  }
  return streamDeck.ui.sendToPropertyInspector({ volumes });
}

for (const metric of metrics) streamDeck.actions.registerAction(new ResourceAction(metric));
streamDeck.ui.onDidAppear(({ action }) => {
  if (action.manifestId.endsWith(".volume")) return sendVolumes();
  if (action.manifestId.endsWith(".fan")) {
    const latest = visible.get(action.id)?.source.latest;
    if (typeof latest === "object" && "fans" in latest) {
      return streamDeck.ui.sendToPropertyInspector({ fanCount: latest.fans.length });
    }
    return streamDeck.ui.sendToPropertyInspector({ error: "Fan readings unavailable. Reselect the key to retry." });
  }
});
streamDeck.ui.onSendToPlugin<{ request: string }>(({ action, payload }) => {
  if (payload.request === "volumes") return sendVolumes();
  if (payload.request === "fonts") {
    const families = loadFonts();
    if (!families) return streamDeck.ui.sendToPropertyInspector({ error: "Could not list installed fonts." });
    for (const display of visible.values()) {
      const family = display.settings.fontFamily;
      if (family && family !== defaultFont && families.has(family) !== !!display.fontWidths) {
        display.fontWidths = measureFont(family);
        draw(display);
      }
    }
    return streamDeck.ui.sendToPropertyInspector({ fontFamilies: [...families] });
  }
  if (payload.request !== "copyColors" && payload.request !== "pasteColors") return;
  const display = visible.get(action.id);
  if (!display) return streamDeck.ui.sendToPropertyInspector({ error: "Reselect the key to try again." });
  const { metric, settings } = display;
  if (payload.request === "copyColors") {
    const palette = colorSettings(metric, settings);
    if (palette.error) return streamDeck.ui.sendToPropertyInspector({ error: palette.error });
    copiedColors = { metric, palette };
    return streamDeck.ui.sendToPropertyInspector({ colorNotice: "Color settings copied." });
  }
  if (!copiedColors) return streamDeck.ui.sendToPropertyInspector({ error: "Copy color settings from a key first." });
  return streamDeck.ui.sendToPropertyInspector(pasteColors(metric, settings, copiedColors));
});
streamDeck.system.onSystemDidWakeUp(() => {
  const keys = [...visible.values()];
  for (const key of keys) unwatch(key.action.id);
  for (const key of keys) watch(key.metric, key.action, key.settings);
});
void streamDeck.connect();
