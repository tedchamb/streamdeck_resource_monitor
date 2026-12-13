import type { Status } from "./metrics.ts";
import type { refreshSeconds } from "./refresh.ts";
import type { LongPress } from "./shortcuts.ts";

export const metrics = [
  "cpu", "heatmap", "topcpu", "gpu", "ane", "memory", "swap", "pressure", "thermal", "fan",
  "disk", "network", "internet", "volume", "uptime", "timemachine",
] as const;
export type Metric = (typeof metrics)[number];
export type SourceMetric = Exclude<Metric, "heatmap">;
export type CoreGroup = "all" | "performance" | "efficiency";
export const historyMinutes = [1, 5, 15, 60] as const;
export const alertDelays = [0, 5, 10, 30, 60] as const;
export const defaultFont = "Helvetica";
export type Settings = {
  view?: "chart" | "column";
  graphStyle?: "area" | "line" | "bars";
  peakHold?: boolean;
  theme?: "dark" | "light";
  fontFamily?: string;
  longPress?: LongPress;
  refreshSeconds?: (typeof refreshSeconds)[number];
  historyMinutes?: (typeof historyMinutes)[number];
  cores?: CoreGroup;
  tileLabel?: "usage" | "id";
  direction?: "total" | "input" | "output";
  probe?: "off" | "cloudflare" | "google";
  quality?: "latency" | "jitter" | "loss";
  fan?: number;
  volume?: string;
  colorMode?: "default" | "fixed" | "severity" | "status";
  fixedColor?: string;
  normalColor?: string;
  warningColor?: string;
  criticalColor?: string;
  nominalColor?: string;
  fairColor?: string;
  seriousColor?: string;
  warningThreshold?: number;
  criticalThreshold?: number;
  alertSeconds?: (typeof alertDelays)[number];
  idleColor?: string;
  preparingColor?: string;
  copyingColor?: string;
  finishingColor?: string;
  stoppingColor?: string;
  errorColor?: string;
};

export const defaultColors: Record<Metric, string> = {
  cpu: "#4fe1ee",
  heatmap: "#4fe1ee",
  topcpu: "#6bcaff",
  gpu: "#afe96a",
  ane: "#f593ef",
  memory: "#bc9aff",
  swap: "#a3b7ff",
  pressure: "#59e68c",
  thermal: "#ffa45b",
  fan: "#67e2c5",
  disk: "#ffbb60",
  network: "#59e6a6",
  internet: "#5bc8ff",
  volume: "#ff8ea8",
  uptime: "#8acbff",
  timemachine: "#75bcff",
};

export function isRate(metric: Metric): boolean {
  return metric === "disk" || metric === "network";
}

export function isPressure(metric: Metric): boolean {
  return metric === "pressure" || metric === "thermal";
}

export function isStatusKey(metric: Metric): boolean {
  return metric === "timemachine" || isPressure(metric);
}

export function refreshOnPress(metric: Metric): boolean {
  return isStatusKey(metric) || metric === "topcpu" || metric === "uptime";
}

function limits(metric: Metric, settings: Settings) {
  if (metric === "fan") return { unit: "RPM", warning: 3500, critical: 5000 };
  if (metric === "internet") {
    if (settings.quality === "loss") return { unit: "%", warning: 2, critical: 5 };
    if (settings.quality === "jitter") return { unit: "ms", warning: 20, critical: 50 };
    return { unit: "ms", warning: 100, critical: 200 };
  }
  if (metric === "swap") return { unit: "GiB", warning: 1, critical: 4 };
  if (metric === "ane") return { unit: "W", warning: 0.8, critical: 0.9 };
  return { unit: isRate(metric) ? "MB/s" : "%", warning: 80, critical: 90 };
}

export function colorSettings(metric: Metric, settings: Settings) {
  const { unit, warning, critical } = limits(metric, settings);
  const {
    colorMode: savedMode = "default", fixedColor = defaultColors[metric],
    normalColor = "#59e68c", warningColor = "#ffdb45", criticalColor = "#ff5555",
    warningThreshold = warning, criticalThreshold = critical, alertSeconds = 0,
  } = settings;
  let colorMode = savedMode;
  if (savedMode === "default" && isPressure(metric)) colorMode = "status";
  if (savedMode === "default" && metric === "heatmap") colorMode = "severity";
  // Time Machine keys saved with v1.2 used progress thresholds for dynamic colors.
  if (isStatusKey(metric) && savedMode === "severity") colorMode = "status";

  let statusColors: Partial<Record<Status, string>> | undefined;
  if (colorMode === "status") {
    if (metric === "pressure") {
      statusColors = { normal: normalColor, warning: warningColor, critical: criticalColor };
    } else if (metric === "thermal") {
      statusColors = {
        nominal: settings.nominalColor ?? "#59e68c",
        fair: settings.fairColor ?? "#ffdb45",
        serious: settings.seriousColor ?? "#ffa45b",
        critical: criticalColor,
      };
    } else if (metric === "timemachine") {
      statusColors = {
        idle: settings.idleColor ?? "#a9b8cd",
        preparing: settings.preparingColor ?? "#ffdb45",
        copying: settings.copyingColor ?? defaultColors.timemachine,
        finishing: settings.finishingColor ?? "#59e68c",
        stopping: settings.stoppingColor ?? "#ffa45b",
        error: settings.errorColor ?? "#ff5555",
      };
    }
  }

  const colors: string[] = [];
  if (statusColors) colors.push(...Object.values(statusColors));
  else if (colorMode === "severity") colors.push(normalColor, warningColor, criticalColor);
  else if (colorMode === "fixed") colors.push(fixedColor);

  let error = "";
  if (colorMode === "status" && !statusColors) {
    error = "Status colors are only available for status keys.";
  } else if (colors.some(color => typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color))) {
    error = "Choose a valid color for each swatch.";
  } else if (colorMode === "severity") {
    if ([warningThreshold, criticalThreshold].some(n => !Number.isFinite(n) || n < 0 || (unit === "%" && n > 100))) {
      error = unit === "%" ? "Enter two percentages from 0 to 100." : `Enter two non-negative values in ${unit}.`;
    } else if (warningThreshold >= criticalThreshold) {
      error = "Warning must be lower than critical.";
    } else if (!alertDelays.includes(alertSeconds)) {
      error = "Choose a valid alert delay.";
    }
  }
  return {
    colorMode, fixedColor, statusColors, normalColor, warningColor, criticalColor,
    warningThreshold, criticalThreshold, alertSeconds, unit, error,
  };
}

export type ColorPreset = { metric: Metric; palette: ReturnType<typeof colorSettings> };

export function pasteColors(metric: Metric, settings: Settings, preset: ColorPreset) {
  const { palette } = preset;
  if (palette.error) return { error: palette.error };
  const colors: Settings = { colorMode: palette.colorMode };
  let colorNotice = "Color settings pasted.";
  if (palette.colorMode === "fixed") {
    colors.fixedColor = palette.fixedColor;
  } else if (palette.statusColors) {
    if (metric !== preset.metric) return { error: "Status colors require the same type of key." };
    for (const [phase, color] of Object.entries(palette.statusColors)) {
      Object.assign(colors, { [`${phase}Color`]: color });
    }
  } else if (palette.colorMode === "severity") {
    if (isStatusKey(metric) || metric === "uptime") return { error: "This key doesn't support severity colors." };
    colors.normalColor = palette.normalColor;
    colors.warningColor = palette.warningColor;
    colors.criticalColor = palette.criticalColor;
    colors.alertSeconds = palette.alertSeconds;
    const { unit } = limits(metric, settings);
    if (palette.unit === unit) {
      colors.warningThreshold = palette.warningThreshold;
      colors.criticalThreshold = palette.criticalThreshold;
    } else {
      colorNotice = `Colors and delay pasted. Kept this key's limits in ${unit}.`;
    }
  }
  return { colors, colorNotice };
}
