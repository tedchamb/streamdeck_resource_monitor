import type { RegistrationInfo } from "@elgato/streamdeck";
import { alertDelays, colorSettings, defaultFont, historyMinutes, isPressure, isRate, isStatusKey, metrics, refreshOnPress, type Settings } from "./settings.ts";
import { defaultShortcut, holdMs, shortcut, shortcuts } from "./shortcuts.ts";
import { defaultRefresh, refreshOptions } from "./refresh.ts";

type ActionInfo = { action: string; payload: { settings: Settings } };
type Message =
  | { event: "didReceiveSettings"; payload: { settings: Settings } }
  | { event: "sendToPropertyInspector"; payload: { volumes: string[] } | { fanCount: number } | { fontFamilies: string[] }
    | { colorNotice: string; colors?: Settings } | { error: string } };

function connectElgatoStreamDeckSocket(port: string, uuid: string, event: string, info: string, actionInfo: string) {
  const { plugin }: RegistrationInfo = JSON.parse(info);
  document.querySelector("#version")!.textContent = `Installed version: ${plugin.version}`;
  const { action, payload }: ActionInfo = JSON.parse(actionInfo);
  const metric = metrics.find(name => action.endsWith(`.${name}`));
  const error = document.querySelector<HTMLElement>("#error")!;
  if (!metric) {
    error.textContent = "Unknown resource action.";
    return;
  }
  const socket = new WebSocket(`ws://127.0.0.1:${port}`);
  const controls = document.querySelector("fieldset")!;
  const graph = document.querySelector<HTMLElement>("#graph")!;
  const graphStyle = document.querySelector<HTMLSelectElement>("#graphStyle")!;
  const refresh = document.querySelector<HTMLSelectElement>("#refreshSeconds")!;
  const history = document.querySelector<HTMLSelectElement>("#historyMinutes")!;
  const peakHold = document.querySelector<HTMLInputElement>("#peakHold")!;
  const cores = document.querySelector<HTMLSelectElement>("#cores")!;
  const tileLabel = document.querySelector<HTMLSelectElement>("#tileLabel")!;
  const direction = document.querySelector<HTMLSelectElement>("#direction")!;
  const probe = document.querySelector<HTMLSelectElement>("#probe")!;
  const quality = document.querySelector<HTMLSelectElement>("#quality")!;
  const fan = document.querySelector<HTMLSelectElement>("#fan")!;
  const volume = document.querySelector<HTMLSelectElement>("#volume")!;
  const theme = document.querySelector<HTMLSelectElement>("#theme")!;
  const font = document.querySelector<HTMLSelectElement>("#fontFamily")!;
  const fontNotice = document.querySelector<HTMLElement>("#fontNotice")!;
  const longPress = document.querySelector<HTMLSelectElement>("#longPress")!;
  const colorMode = document.querySelector<HTMLSelectElement>("#colorMode")!;
  const fixedColor = document.querySelector<HTMLInputElement>('input[name="fixedColor"]')!;
  const statusColors = document.querySelector<HTMLElement>("#statusColors")!;
  const severity = document.querySelector<HTMLElement>("#severity")!;
  const delay = document.querySelector<HTMLSelectElement>("#alertSeconds")!;
  const warning = document.querySelector<HTMLInputElement>("#warningThreshold")!;
  const critical = document.querySelector<HTMLInputElement>("#criticalThreshold")!;
  const colorError = document.querySelector<HTMLElement>("#colorError")!;
  const colorNotice = document.querySelector<HTMLElement>("#colorNotice")!;
  let settings = payload.settings;
  let mounts = ["/"];
  let fanCount: number | undefined;
  let fontsLoaded = false;
  let missingFont: HTMLOptionElement | undefined;

  font.add(new Option(`${defaultFont} (default)`, defaultFont));
  longPress.add(new Option(`Default: ${defaultShortcut(metric).label}`, "default"));
  for (const [id, target] of Object.entries(shortcuts)) longPress.add(new Option(target.label, id));
  longPress.add(new Option("Do nothing", "none"));
  const intervals = refreshOptions(metric);
  const defaultInterval = defaultRefresh(metric);
  for (const seconds of intervals) {
    const label = seconds === 1 ? "1 second" : `${seconds} seconds`;
    refresh.add(new Option(seconds === defaultInterval ? `${label} (default)` : label, String(seconds)));
  }
  for (const seconds of alertDelays) {
    delay.add(new Option(seconds ? `${seconds} seconds` : "Immediate", String(seconds)));
  }
  const hasChart = !refreshOnPress(metric) && metric !== "heatmap";
  if (hasChart) {
    document.querySelector<HTMLElement>("#history")!.hidden = false;
    document.querySelector<HTMLElement>("#peakRow")!.hidden = false;
    for (const minutes of historyMinutes) {
      history.add(new Option(`${minutes} minute${minutes === 1 ? "" : "s"}`, String(minutes)));
    }
  }
  if (isPressure(metric) || metric === "heatmap") colorMode.remove(0);
  if (metric !== "uptime") {
    colorMode.add(isStatusKey(metric) ? new Option("By status", "status") : new Option("By severity", "severity"));
  }
  if (isRate(metric)) {
    document.querySelector<HTMLElement>("#activity")!.hidden = false;
    const disk = metric === "disk";
    direction.add(new Option(disk ? "Read + write" : "Download + upload", "total"));
    direction.add(new Option(disk ? "Read" : "Download", "input"));
    direction.add(new Option(disk ? "Write" : "Upload", "output"));
    document.querySelector("#scale")!.textContent = "Scale follows the peak over the selected history (minimum 1 kB/s).";
  } else if (metric === "ane") {
    document.querySelector("#scale")!.textContent = "Power, not utilization. Scale follows the selected history (minimum 1 W).";
  } else if (metric === "swap") {
    document.querySelector("#scale")!.textContent = "Swap in use. Scale follows the selected history (minimum 1 GiB).";
  } else if (metric === "fan") {
    document.querySelector<HTMLElement>("#cooling")!.hidden = false;
    document.querySelector("#scale")!.textContent = "Read-only speed. Scale follows the selected history (minimum 5,000 RPM).";
  } else if (metric === "internet") {
    document.querySelector<HTMLElement>("#internet")!.hidden = false;
    document.querySelector("#scale")!.textContent = "Selecting a target sends at most one ping per second while visible. Jitter and loss use the last 60 attempts.";
  }
  if (metric === "cpu") {
    document.querySelector<HTMLElement>("#processor")!.hidden = false;
    document.querySelector("#scale")!.textContent = "Separate core groups require Apple silicon.";
  } else if (metric === "heatmap") {
    document.querySelector<HTMLElement>("#display")!.hidden = true;
    document.querySelector<HTMLElement>("#tiles")!.hidden = false;
    document.querySelector("#press")!.textContent = "Press to switch between usage and logical CPU IDs.";
    document.querySelector("#scale")!.textContent = "Stronger color means higher usage. P = performance, E = efficiency.";
  } else if (metric === "volume") {
    document.querySelector<HTMLElement>("#storage")!.hidden = false;
    document.querySelector<HTMLButtonElement>("#storage button")!.onclick = () => {
      socket.send(JSON.stringify({ action, context: uuid, event: "sendToPlugin", payload: { request: "volumes" } }));
    };
  } else if (metric === "uptime") {
    document.querySelector<HTMLElement>("#display")!.hidden = true;
    document.querySelector("#press")!.textContent = "Press to refresh days and hours since your Mac last restarted.";
    document.querySelector<HTMLElement>("#scale")!.hidden = true;
  } else if (metric === "topcpu") {
    document.querySelector<HTMLElement>("#display")!.hidden = true;
    document.querySelector("#press")!.textContent = "Press to refresh the app using the most CPU.";
    document.querySelector("#scale")!.textContent = "Share of total CPU capacity for your apps, including bundled helpers.";
  } else if (isStatusKey(metric)) {
    document.querySelector<HTMLElement>("#display")!.hidden = true;
    document.querySelector("#press")!.textContent = metric === "timemachine"
      ? "Press to refresh status. This never starts or stops a backup."
      : metric === "thermal" ? "Press to refresh. macOS reports thermal pressure, not a temperature."
      : "Press to refresh. macOS sets the pressure level, independently of RAM usage.";
    document.querySelector<HTMLElement>("#scale")!.hidden = true;
  }

  const updateColors = (palette = colorSettings(metric, settings)) => {
    colorMode.value = palette.colorMode;
    fixedColor.hidden = palette.colorMode !== "fixed";
    fixedColor.value = palette.fixedColor;
    statusColors.hidden = !palette.statusColors;
    if (palette.statusColors) {
      for (const [phase, color] of Object.entries(palette.statusColors)) {
        let input = statusColors.querySelector<HTMLInputElement>(`[name="${phase}Color"]`);
        if (!input) {
          const row = document.createElement("label");
          row.className = "row";
          const label = document.createElement("span");
          label.className = "label";
          label.textContent = phase[0]!.toUpperCase() + phase.slice(1);
          input = document.createElement("input");
          input.type = "color";
          input.name = `${phase}Color`;
          input.setAttribute("aria-label", `${label.textContent} color`);
          row.append(label, input);
          statusColors.append(row);
        }
        input.value = color;
      }
    }
    severity.hidden = palette.colorMode !== "severity";
    delay.value = String(palette.alertSeconds);
    warning.max = critical.max = palette.unit === "%" ? "100" : "";
    for (const name of ["normalColor", "warningColor", "criticalColor"] as const) {
      severity.querySelector<HTMLInputElement>(`#${name}`)!.value = palette[name];
    }
    warning.value = String(palette.warningThreshold);
    critical.value = String(palette.criticalThreshold);
    for (const unit of severity.querySelectorAll(".unit")) unit.textContent = palette.unit;
    const suffix = palette.unit === "%" ? "%" : ` ${palette.unit}`;
    document.querySelector("#normalLimit")!.textContent = `Up to ${warning.value}${suffix}`;
    colorError.textContent = palette.error;
  };

  const updateDisplay = () => {
    missingFont?.remove();
    const family = settings.fontFamily ?? defaultFont;
    font.value = family;
    if (font.selectedIndex === -1) {
      missingFont = new Option(family, family, false, true);
      missingFont.disabled = true;
      font.add(missingFont);
    }
    fontNotice.hidden = !fontsLoaded || !font.selectedOptions[0]?.disabled;
    fontNotice.textContent = fontNotice.hidden ? "" : `Font unavailable on this Mac. Using ${defaultFont}.`;
    graph.hidden = !hasChart || settings.view === "column";
    graphStyle.value = settings.graphStyle ?? "area";
    peakHold.checked = settings.peakHold ?? false;
    longPress.value = settings.longPress ?? "default";
    const target = shortcut(metric, settings.longPress);
    document.querySelector("#hold")!.textContent = target ? `Hold for ${holdMs / 1000} s to open ${target.label}.`
      : target === null ? "Long press is off. Taps still work." : "Choose a valid long-press action.";
  };

  const save = (next: Settings) => {
    const palette = colorSettings(metric, next);
    if (palette.error) {
      colorError.textContent = palette.error;
      return false;
    }
    settings = next;
    updateDisplay();
    updateColors(palette);
    socket.send(JSON.stringify({ action, context: uuid, event: "setSettings", payload: settings }));
    return true;
  };

  for (const request of ["copyColors", "pasteColors"]) {
    document.getElementById(request)!.onclick = () => {
      colorNotice.textContent = "";
      if (request === "copyColors" && colorError.textContent) return;
      socket.send(JSON.stringify({ action, context: uuid, event: "sendToPlugin", payload: { request } }));
    };
  }

  function update() {
    updateDisplay();
    for (const radio of document.querySelectorAll<HTMLInputElement>('input[name="view"]')) {
      radio.checked = radio.value === (settings.view ?? "chart");
    }
    history.value = String(settings.historyMinutes ?? 1);
    refresh.value = String(settings.refreshSeconds ?? defaultInterval);
    cores.value = settings.cores ?? "all";
    tileLabel.value = settings.tileLabel ?? "usage";
    direction.value = settings.direction ?? "total";
    probe.value = settings.probe ?? "off";
    quality.value = settings.quality ?? "latency";
    theme.value = settings.theme ?? "dark";
    updateColors();
    if (metric === "fan") {
      const selected = settings.fan ?? 0;
      fan.replaceChildren(new Option(fanCount === 0 ? "No fan sensors" : "Fastest fan", "0"));
      for (let i = 1; i <= (fanCount ?? 0); i++) fan.add(new Option(`Fan ${i}`, String(i)));
      if (selected > (fanCount ?? 0)) fan.add(new Option(`Fan ${selected} (unavailable)`, String(selected)));
      fan.value = String(selected);
    }
    if (metric !== "volume") return;
    const selected = settings.volume ?? "/";
    volume.replaceChildren();
    for (const path of mounts) {
      volume.add(new Option(path === "/" ? "Startup disk" : path.slice("/Volumes/".length), path));
    }
    if (!mounts.includes(selected)) volume.add(new Option(`${selected} (offline)`, selected));
    volume.value = selected;
  }

  update();
  socket.onopen = () => {
    socket.send(JSON.stringify({ event, uuid }));
    socket.send(JSON.stringify({ action, context: uuid, event: "sendToPlugin", payload: { request: "fonts" } }));
    controls.disabled = false;
  };
  socket.onclose = () => {
    controls.disabled = true;
    error.textContent = "Disconnected from Stream Deck. Reselect the key to reconnect.";
  };
  socket.onmessage = ({ data }) => {
    const message: Message = JSON.parse(data);
    if (message.event === "didReceiveSettings") {
      settings = message.payload.settings;
    } else if (message.event === "sendToPropertyInspector") {
      if ("error" in message.payload) {
        error.textContent = message.payload.error;
        return;
      }
      if ("fontFamilies" in message.payload) {
        font.options.length = 1;
        for (const family of message.payload.fontFamilies) {
          if (family !== defaultFont) font.add(new Option(family, family));
        }
        fontsLoaded = true;
        updateDisplay();
        return;
      }
      error.textContent = "";
      if ("colorNotice" in message.payload) {
        const { colors, colorNotice: notice } = message.payload;
        if (!colors || save({ ...settings, ...colors })) colorNotice.textContent = notice;
        return;
      }
      if ("fanCount" in message.payload) fanCount = message.payload.fanCount;
      else mounts = message.payload.volumes;
    }
    update();
  };
  controls.onchange = ({ target }) => {
    if (target instanceof HTMLSelectElement || target instanceof HTMLInputElement) {
      colorNotice.textContent = "";
      const next = { ...settings, [target.name]: target.value };
      if (target === peakHold) next.peakHold = peakHold.checked;
      if (target === refresh) {
        const seconds = intervals.find(value => value === Number(refresh.value));
        if (!seconds) {
          error.textContent = "Choose a valid refresh interval.";
          return;
        }
        next.refreshSeconds = seconds;
      }
      if (target === fan) next.fan = Number(fan.value);
      if (target === delay) {
        const seconds = alertDelays.find(value => value === Number(delay.value));
        if (seconds === undefined) {
          colorError.textContent = "Choose a valid alert delay.";
          return;
        }
        next.alertSeconds = seconds;
      }
      if (target === history) {
        const minutes = historyMinutes.find(value => value === Number(history.value));
        if (!minutes) {
          error.textContent = "Choose a valid history window.";
          return;
        }
        next.historyMinutes = minutes;
      }
      if (target === quality) {
        delete next.warningThreshold;
        delete next.criticalThreshold;
      }
      if (statusColors.contains(target)) next.colorMode = "status";
      if (target === warning || target === critical) {
        // Read the pair together so users can move both limits past the old critical threshold.
        next.warningThreshold = warning.valueAsNumber;
        next.criticalThreshold = critical.valueAsNumber;
      }
      save(next);
    }
  };
}

Object.assign(window, { connectElgatoStreamDeckSocket });
