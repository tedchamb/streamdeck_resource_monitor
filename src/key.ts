import { Alerts } from "./alerts.ts";
import { chartIntervals } from "./history.ts";
import { memoryLevels, thermalLevels, type CoreLoad, type Sample, type Status } from "./metrics.ts";
import { colorSettings, defaultColors, defaultFont, isPressure, isRate, type Metric, type Settings } from "./settings.ts";

const dark = { background: "#0a1322", text: "#f6f9ff", grid: "#26384e", track: "#25354a", marker: "#ffffff" };
const light = { background: "#f6f9ff", text: "#0a1322", grid: "#c4d2e2", track: "#d6e1ef", marker: "#0a1322" };
type Theme = typeof dark;

function lightInk(color: string) {
  // Cap relative luminance for contrast on the light background, without changing the saved swatch.
  const linear = (offset: number) => {
    const c = parseInt(color.slice(offset, offset + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const r = linear(1), g = linear(3), b = linear(5);
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (luminance <= 0.16) return color;
  return "#" + [r, g, b].map(channel => {
    const c = channel * 0.16 / luminance;
    const srgb = c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
    return Math.round(srgb * 255).toString(16).padStart(2, "0");
  }).join("");
}

const paths = {
  category: "M2 14h5l3-10 4 16 3-10h5",
  cpu: "M5 5h14v14H5z M9 9h6v6H9z M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3M19 9h3m-3 6h3",
  heatmap: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  topcpu: "M3 20V10h6v10m0 0V4h6v16m0 0v-7h6v7H3",
  gpu: "M2 5h20v13H2z M6 18v3h9v-3M8 8a3.5 3.5 0 1 0 0 7 3.5 3.5 0 1 0 0-7M15 10h3m-3 3h3",
  ane: "M5 3a2.5 2.5 0 1 0 0 5 2.5 2.5 0 1 0 0-5M5 16a2.5 2.5 0 1 0 0 5 2.5 2.5 0 1 0 0-5M19 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 1 0 0-5M5 8v8M7.5 6.5l9 4.5m0 2-9 4.5",
  memory: "M2 6h20v11H2z M6 10v3m4-3v3m4-3v3m4-3v3M5 17v2m4-2v2m6-2v2m4-2v2",
  swap: "M3 7h18l-4-4m4 4-4 4M21 17H3l4-4m-4 4 4 4",
  pressure: "M3 18a10 10 0 1 1 18 0H3z M12 14l5-6M5 12h2m5-7v2",
  thermal: "M7 13V5a3 3 0 0 1 6 0v8a5 5 0 1 1-6 0M10 9v9m7-13h3m-3 4h2m-2 4h3",
  fan: "M10 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0M11 10C6-1 20 1 16 6l-3 4M14 12c13 0 5 11 2 6l-3-4M11 14C4 25 0 12 6 12h4",
  disk: "M2 14l4-10h12l4 10v6H2z M2 14h20M6 17h1m3 0h1",
  network: "M7 20V4M2 9l5-5 5 5M17 4v16m-5-5 5 5 5-5",
  download: "M12 3v18M5 14l7 7 7-7",
  upload: "M12 21V3M5 10l7-7 7 7",
  internet: "M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0M2 12h20M12 2q-8 10 0 20 8-10 0-20",
  volume: "M3 6a9 3.5 0 1 0 18 0 9 3.5 0 1 0-18 0v12a9 3.5 0 0 0 18 0V6M3 12a9 3.5 0 0 0 18 0",
  uptime: "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18M12 7v5l4 2",
  timemachine: "M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l4 2",
};

const networkHeaders = {
  total: { label: "NET", icon: "network" },
  input: { label: "DOWN", icon: "download" },
  output: { label: "UP", icon: "upload" },
} as const;

function glyph(name: keyof typeof paths, color: string): string {
  return `<path d="${paths[name]}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>`;
}

export function icon(name: keyof typeof paths, size: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24">${glyph(name, "#ffffff")}</svg>`;
}

function caption(metric: Metric, { cores = "all", tileLabel, direction = "total", quality = "latency", fan, volume = "/" }: Settings): string {
  switch (metric) {
    case "cpu": return { all: "CPU", performance: "P-CORES", efficiency: "E-CORES" }[cores];
    case "heatmap": return tileLabel === "id" ? "CPU ID" : "CPU %";
    case "topcpu": return "TOP CPU";
    case "gpu": return "GPU";
    case "ane": return "ANE";
    case "memory": return "RAM";
    case "swap": return "SWAP";
    case "pressure": return "MEMORY";
    case "thermal": return "THERMAL";
    case "fan": return fan ? `FAN ${fan}` : "FAN";
    case "uptime": return "UPTIME";
    case "timemachine": return "BACKUP";
    case "disk": return { total: "DISK", input: "READ", output: "WRITE" }[direction];
    case "network": return networkHeaders[direction].label;
    case "internet": return { latency: "PING", jitter: "JITTER", loss: "LOSS" }[quality];
    case "volume": {
      if (volume === "/") return "STARTUP";
      const name = volume.slice(volume.lastIndexOf("/") + 1).normalize().toUpperCase();
      return Array.from(name.replace(/[\x00-\x1f]/g, " ")).slice(0, 7).join("");
    }
  }
}

export function formatRate(value: number, units = ["B/s", "kB/s", "MB/s", "GB/s", "TB/s", "PB/s"], base = 1000): [string, string] {
  let unit = 0;
  while (value >= base - 0.5 && unit < units.length - 1) {
    value /= base;
    unit++;
  }
  const precision = !unit || value >= 99.95 ? 0 : value >= 9.995 ? 1 : 2;
  return [value.toFixed(precision), units[unit]!];
}

function formatValue(metric: Metric, value: number | undefined, settings: Settings): [string, string] {
  if (value === undefined) return ["--", ""];
  if (isRate(metric)) return formatRate(value);
  if (metric === "ane") return formatRate(value * 1000, ["mW", "W"]);
  if (metric === "swap") return formatRate(value * 1024 ** 3, ["B", "KiB", "MiB", "GiB", "TiB"], 1024);
  if (metric === "fan") return [String(Math.round(value)), "RPM"];
  if (metric === "internet") {
    if (settings.quality === "loss") return [String(Math.round(value * 10) / 10), "%"];
    return [value.toFixed(value < 10 ? 1 : 0), "ms"];
  }
  return [String(Math.round(value)), "%"];
}

function chart(values: (number | undefined)[], scale: number, color: string, style: Settings["graphStyle"], theme: Theme, marker: string): string {
  const grid = `<path d="M10 82H134V134H10Z M10 95H134M10 108H134M10 121H134 M41 82V134M72 82V134M103 82V134"
    fill="none" stroke="${theme.grid}" stroke-width="1.6"/>`;
  if (!values.length) return grid;

  const y = (value: number) => (134 - 52 * value / scale).toFixed(1);
  const latest = values.at(-1)!;
  if (style === "bars") {
    // Three history intervals per bar stay legible on a 72 px key. The last bar is live.
    const peaks: number[] = [];
    values.forEach((value, index) => {
      if (value === undefined) return;
      const bar = Math.ceil((values.length - 1 - index) / 3);
      peaks[bar] = Math.max(peaks[bar] ?? 0, value);
    });
    const step = 124 / (chartIntervals / 3 + 1);
    const x = (i: number) => (134 - (i + 0.5) * step).toFixed(1);
    const bars = peaks.map((peak, i) => `M${x(i)} 134V${y(peak)}`).join(" ");
    return `${grid}
      <path d="${bars}" stroke="${color}" stroke-width="4.4" fill="none"/>
      <circle cx="${x(0)}" cy="${y(latest)}" r="3" fill="${marker}"/>`;
  }
  const x = (i: number) => (134 - 124 * (values.length - 1 - i) / chartIntervals).toFixed(1);
  const first = values.findIndex(v => v !== undefined);
  const line = values.flatMap((v, i) => v === undefined ? [] : [`${x(i)} ${y(v)}`]).join(" L");
  const area = style === "line" ? "" : `<path d="M${line} V134 H${x(first)} Z" fill="${color}" fill-opacity="0.25"/>`;
  return `${grid}${area}
    <path d="M${line}" fill="none" stroke="${color}" stroke-width="3.6" stroke-linejoin="round"/>
    <circle cx="134" cy="${y(latest)}" r="4" fill="${marker}"/>`;
}

function peakMarker(fraction: number, column: boolean, theme: Theme): string {
  const y = (134 - (column ? 92 : 52) * fraction).toFixed(1);
  const line = column ? `M101 ${y}H137` : `M10 ${y}H134`;
  return `<g stroke-width="2.5" ${column ? "" : 'stroke-dasharray="6 4"'}>
    <path d="${line}" stroke="${theme.background}" stroke-width="4.5"/>
    <path d="${line}" stroke="${theme.marker}"/>
  </g>`;
}

function column(fraction: number, color: string, theme: Theme): string {
  const height = 92 * fraction;
  return `<rect x="105" y="42" width="28" height="92" fill="${theme.track}"/>
    <rect x="105" y="${(134 - height).toFixed(1)}" width="28" height="${height.toFixed(1)}" fill="${color}"/>
    <path d="M105 65h28M105 88h28M105 111h28" stroke="${theme.background}" stroke-opacity="0.45" stroke-width="2"/>`;
}

type Fit = (text: string, available: number, size: number) => number;

function chartValue(number: string, unit: string, color: string, fit: Fit): string {
  if (!unit || unit === "%") {
    const size = fit(number.replace("&lt;", "<") + unit, 132, number.length === 4 ? 36 : 46);
    return `<text x="72" y="71" font-size="${size}">${number}${unit}</text>`;
  }
  // Some SVG renderers ignore font sizes inside tspan. Center the two text runs separately.
  const digits = number.includes(".") ? 3.5 : Math.min(4, number.length);
  const unitWidth = unit.length === 1 ? 20 : unit === "mW" || unit === "B/s" ? 32 : 46;
  const size = fit(number, 20 * digits, number.length > 4 ? 28 : 36);
  return `<text x="${69 - unitWidth / 2}" y="69" font-size="${size}">${number}</text>
    <text x="${75 + 10 * digits}" y="69" font-size="${fit(unit, unitWidth, 20)}" fill="${color}">${unit}</text>`;
}

type Palette = ReturnType<typeof colorSettings>;

function heatmap(cores: CoreLoad[], showIds: boolean, palette: Palette, alerts: Alerts, theme: Theme, fit: Fit): string {
  const columns = Math.ceil(Math.sqrt(cores.length));
  const groups = (["performance", "efficiency", undefined] as const).map(type => {
    const members = cores.filter(core => core.group === type);
    return { type, members, rows: Math.ceil(members.length / columns) };
  }).filter(group => group.members.length);
  const height = 98 / groups.reduce((sum, group) => sum + group.rows, 0);
  const left = groups.some(group => group.type) ? 26 : 9;
  let y = 38;
  let svg = "";
  for (const { type, members, rows } of groups) {
    const count = Math.ceil(members.length / rows);
    const width = (138 - left) / count;
    const size = Math.min(18, (width - 4) / 1.9, height * 0.6);
    if (type) {
      const group = type === "performance" ? "P" : "E";
      svg += `<text x="13" y="${y + rows * height / 2 + 4}" font-size="${fit(group, 20, 16)}">${group}</text>`;
    }
    for (const [index, { id, usage }] of members.entries()) {
      const x = left + index % count * width;
      const top = y + Math.floor(index / count) * height;
      const reading = typeof usage === "number" ? usage : undefined;
      if (reading === undefined) alerts.reset(id);
      const color = reading === undefined ? theme.track : palette.colorMode === "fixed"
        ? palette.fixedColor : alerts.color(reading, palette, id);
      const opacity = reading === undefined ? 1 : 0.3 + 0.7 * reading / 100;
      const rgb = parseInt(color.slice(1), 16);
      const brightness = 0.299 * (rgb >> 16) + 0.587 * ((rgb >> 8) & 255) + 0.114 * (rgb & 255);
      const blended = brightness * opacity + (theme === light ? 249 : 0) * (1 - opacity);
      svg += `<rect x="${x}" y="${top}" width="${width - 3}" height="${height - 3}" rx="3" fill="${color}" fill-opacity="${opacity.toFixed(2)}"/>`;
      if (size >= 7) {
        const text = showIds ? id : reading === undefined ? "--" : Math.round(reading);
        const tileSize = fit(String(text), width - 5, size);
        svg += `<text x="${x + (width - 3) / 2}" y="${top + (height - 3) / 2 + tileSize * 0.35}" font-size="${tileSize}"
          fill="${blended > 125 ? dark.background : dark.marker}">${text}</text>`;
      }
    }
    y += rows * height;
  }
  return svg;
}

function escapeText(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function textSize(text: string, available: number, maximum: number, widths?: Record<string, number>) {
  const width = Array.from(text).reduce((sum, ch) => sum + (widths?.[ch] ?? (ch > "~" || "MW".includes(ch) ? 1 : 0.75)), 0);
  return Math.max(1, Math.min(maximum, Math.floor(available / width)));
}

function appName(name: string, color: string, widths?: Record<string, number>) {
  const chars = Array.from(name.normalize().replace(/[\x00-\x1f]/g, " ").trim());
  const split = chars.lastIndexOf(" ", 12);
  const end = chars.length <= 12 ? chars.length : split > 0 && split >= chars.length - 13 ? split : 12;
  const lines = [chars.slice(0, end).join(""), chars.slice(end).join("").trim()].filter(Boolean);
  return lines.map((line, i) => {
    const letters = Array.from(line);
    const text = letters.length > 12 ? letters.slice(0, 9).join("") + "..." : line;
    return `<text x="72" y="${lines.length === 1 ? 115 : 100 + i * 26}" font-size="${textSize(text, 124, 23, widths)}" fill="${color}">${escapeText(text)}</text>`;
  }).join("");
}

function pressureStatus(levels: readonly string[], status: Status | undefined, color: string, theme: Theme, fit: Fit): string {
  const level = levels.findIndex(name => name === status);
  const label = level < 0 ? "--" : status!.toUpperCase();
  const step = 128 / levels.length;
  const bars = levels.map((_, i) => `<rect x="${10 + i * step}" y="111" width="${step - 4}" height="16"
    rx="4" fill="${i <= level ? color : theme.track}"/>`).join("");
  return `<text x="72" y="57" font-size="${fit("PRESSURE", 128, 18)}">PRESSURE</text>
    <text x="72" y="93" font-size="${fit(label, 128, Math.min(27, Math.floor(178 / label.length)))}">${label}</text>${bars}`;
}

function backupProgress(value: number | undefined, status: Status | undefined, color: string, theme: Theme, fit: Fit): string {
  if (status || value === undefined) {
    const phase = status && status !== "waiting" ? status.toUpperCase() : "--";
    const size = fit(phase, 132, Math.min(40, Math.floor(185 / phase.length)));
    return `<text x="72" y="94" font-size="${size}">${phase}</text>`;
  }
  const percent = value < 100 ? Math.min(99, Math.round(value)) : 100;
  return `${chartValue(String(percent), "%", color, fit)}
    <text x="72" y="101" font-size="${fit("COPYING", 128, 21)}" fill="${color}">COPYING</text>
    <rect x="10" y="115" width="124" height="16" rx="5" fill="${theme.track}"/>
    <rect x="10" y="115" width="${(124 * value / 100).toFixed(2)}" height="16" rx="5" fill="${color}"/>`;
}

export function renderKey(
  metric: Metric, settings: Settings, values: (number | undefined)[], status?: Status, latest?: Sample,
  alerts = new Alerts(), widths?: Record<string, number>,
): string {
  const label = caption(metric, settings);
  const iconName = metric === "network" ? networkHeaders[settings.direction ?? "total"].icon : metric;
  const escaped = escapeText(label);
  const font = escapeText(settings.fontFamily ?? defaultFont).replaceAll('"', "&quot;");
  const fit: Fit = (text, available, size) => widths ? textSize(text, available, size, widths) : size;
  const rate = isRate(metric);
  const palette = colorSettings(metric, settings);
  const scaled = palette.unit !== "%";
  const minimum = rate ? 1000 : metric === "fan" ? 5000
    : palette.unit === "ms" ? (settings.quality === "jitter" ? 20 : 100) : 1;
  const peak = values.reduce<number>((max, value) => Math.max(max, value ?? 0), 0);
  const scale = scaled ? Math.max(minimum, peak) : 100;
  const value = values.at(-1);
  const [number, unit] = formatValue(metric, value, settings);

  let highlight: string | undefined;
  if (palette.error) {
    status = "error";
  } else if (palette.colorMode === "fixed") {
    highlight = palette.fixedColor;
  } else if (palette.statusColors) {
    const phase = status ?? (value === undefined ? "waiting" : "copying");
    highlight = palette.statusColors[phase];
  } else if (palette.colorMode === "severity" && metric !== "heatmap" && value !== undefined && !status) {
    highlight = alerts.color(rate ? value / 1_000_000 : value, palette);
  }
  const theme = settings.theme === "light" ? light : dark;
  const accent = highlight ?? defaultColors[metric];
  const color = theme === light ? lightInk(accent) : accent;
  const text = highlight ? color : theme.text;

  let body: string;
  if (status === "off" || status === "timeout") {
    const message = status === "off" ? "OFF" : "NO REPLY";
    body = `<text x="72" y="94" font-size="${fit(message, 132, 22)}">${message}</text>`;
  } else if (status === "offline" || status === "error" || status === "unavailable") {
    const message = status === "unavailable" ? "N/A" : status.toUpperCase();
    body = `<text x="72" y="94" font-size="${fit(message, 132, 25)}">${message}</text>`;
  } else if (metric === "uptime") {
    const text = value === undefined ? "--" : `${Math.floor(value / 86400)}d ${Math.floor(value / 3600) % 24}h`;
    body = `<text x="72" y="86" font-size="${textSize(text, 132, 42, widths)}">${text}</text>
      <text x="72" y="119" font-size="${fit("SINCE BOOT", 132, 17)}" fill="${color}">SINCE BOOT</text>`;
  } else if (metric === "topcpu") {
    const message = status === "idle" ? "IDLE" : "--";
    body = typeof latest === "object" && "app" in latest
      ? chartValue(latest.percent < 1 ? "&lt;1" : number, "%", color, fit) + appName(latest.app, color, widths)
      : `<text x="72" y="94" font-size="${fit(message, 132, 38)}">${message}</text>`;
  } else if (metric === "heatmap") {
    body = typeof latest === "object" && "cores" in latest
      ? heatmap(latest.cores, settings.tileLabel === "id", palette, alerts, theme, fit)
      : `<text x="72" y="94" font-size="40">--</text>`;
  } else if (isPressure(metric)) {
    body = pressureStatus(metric === "thermal" ? thermalLevels : memoryLevels, status, color, theme, fit);
  } else if (metric === "timemachine") {
    body = backupProgress(value, status, color, theme, fit);
  } else if (settings.view === "column") {
    const reading = number + (scaled ? "" : unit);
    const size = fit(reading, 94, scaled || number.length >= 3 ? 34 : 43);
    body = `${column((value ?? 0) / scale, color, theme)}
      <text x="52" y="${scaled ? 87 : 103}" font-size="${size}">${reading}</text>
      ${scaled ? `<text x="52" y="115" font-size="${fit(unit, 94, 23)}" fill="${color}">${unit}</text>` : ""}`;
    if (settings.peakHold && peak > 0) body += peakMarker(peak / scale, true, theme);
  } else {
    body = chart(values, scale, color, settings.graphStyle, theme, highlight ? color : theme.marker) + chartValue(number, unit, color, fit);
    if (settings.peakHold && peak > 0) body += peakMarker(peak / scale, false, theme);
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
    <rect width="144" height="144" fill="${theme.background}"/>
    <g transform="translate(10 7)">${glyph(iconName, color)}</g>
    <g font-family="${font}" font-weight="bold" fill="${text}">
      <text x="41" y="28" font-size="${textSize(label, 96, 24, widths)}" fill="${color}">${escaped}</text>
      <g text-anchor="middle">${body}</g>
    </g>
  </svg>`;
}
