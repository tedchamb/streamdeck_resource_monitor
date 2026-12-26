# Mac Resource Monitor

One Elgato Stream Deck plugin with macOS resource meters and status keys.
**Tap a chart** to switch to a single vertical column, or tap again to
return to its history. **Hold a key** to open its Mac shortcut.

![CPU, memory, disk, network and startup volume with sample values, as time charts above and columns below](preview.png)

## Install and use

Requires **macOS 13 or later** (Apple silicon or Intel) and **Stream Deck 7.1
or later**. The installer includes the plugin and its native module; no separate
monitoring service or Node.js installation is needed to use it.

Mac Resource Monitor is distributed under the [MIT License](LICENSE).
The installer includes the license and third-party notices.

1. [Verify your download](#verify-a-download-before-opening-it), then
   double-click `com.tedchamb.resource-monitor.streamDeckPlugin` and confirm
   installation in Stream Deck. If starting from source, build it below first.
2. Find **Mac Resource Monitor** in the actions list and drag an action to a key.
3. Select the key to choose its display, font, colors and, where applicable, cores, direction or volume.
   Add the same action more than once to see different readings side by side.

To check which plugin version is installed, select any Mac Resource Monitor
key and look for **Installed version** at the bottom of its settings.

### Verify a download before opening it

In the download directory, use an authenticated, current [GitHub CLI](https://cli.github.com/)
and replace the example tag with the exact release you downloaded:

```sh
repo=tedchamb/streamdeck_resource_monitor
file=com.tedchamb.resource-monitor.streamDeckPlugin
tag=v1.24.3
gh release verify-asset "$tag" "$file" --repo "$repo"
```

This checks the installer against GitHub's signed immutable release. For
`v1.24.3` and later, also compare the release commit with the commit signed by
**Verify build**. Fetch the bundles by file digest first because GitHub's API
doesn't accept the custom build predicate as a search filter.

```sh
gh api "repos/$repo/commits/$tag" --jq .sha
digest=$(shasum -a 256 "$file" | cut -d' ' -f1)
folder=$(mktemp -d) &&
gh api "repos/$repo/attestations/sha256:$digest" --jq '.attestations[].bundle' > "$folder/build.jsonl" &&
gh attestation verify "$file" --repo "$repo" --bundle "$folder/build.jsonl" --source-ref refs/heads/main \
  --signer-workflow "$repo/.github/workflows/verify-build.yml" \
  --predicate-type "https://github.com/$repo/installer-build/v1" \
  --format json --jq '.[].verificationResult.statement.predicate.sourceCommit'
```

The signed `sourceCommit` is the checkout used to build the installer, which
can differ from the event that queued the workflow. If verification fails,
the expected attestation is missing, or no printed commit matches the tag,
do not open the file. Download it again from the
[official releases](https://github.com/tedchamb/streamdeck_resource_monitor/releases)
and [report a persistent mismatch privately](SECURITY.md).

## Actions

| Action | Reading | Key options |
| --- | --- | --- |
| CPU Usage | Non-idle time across the selected CPU cores | All, performance or efficiency cores |
| CPU Heatmap | One tile for each logical CPU | Press to switch between usage and CPU IDs |
| Top CPU App | Busiest app and its share of total CPU capacity | Press to refresh |
| GPU Usage | GPU utilization | Chart or column |
| Neural Engine Power | Average Apple Neural Engine power in mW or W | Chart or column |
| Memory Usage | Estimated physical RAM in use, not memory pressure | Chart or column |
| Swap Usage | Disk space used for virtual memory | Chart or column |
| Memory Pressure | macOS memory pressure level | Colors by status, press to refresh |
| Thermal Pressure | System thermal state | Colors by status, press to refresh |
| Fan Speed | Actual cooling fan speed in RPM | Fastest fan or an individual fan |
| Disk Activity | Aggregate block storage throughput | Read + write, read, or write |
| Network Activity | Wi-Fi and Ethernet throughput | Download (down arrow), upload (up arrow), or both |
| Internet Quality | Round-trip latency, jitter or packet loss | Choose a ping target and measurement |
| Volume Usage | Percentage of capacity used | Startup disk or a mounted volume |
| System Uptime | Whole days and hours since the Mac last restarted | Press to refresh |
| Time Machine | Current backup phase and percentage complete | Colors by status, press to refresh |

**Hold for 0.7 seconds** to open a shortcut. By default most keys open
**Activity Monitor**. Network Activity and Internet Quality open Network
settings, Volume Usage opens Storage settings, and Time Machine opens its
settings. Use **Long press** on any key to choose one of those four targets,
restore **Default**, or select **Do nothing**. Holding won't also trigger
the tap action, even with the shortcut disabled. Taps take effect on release.

Choose **Refresh** on each key for a faster response or lower monitoring
overhead. Most keys support 0.5, 1, 2, 5, 10, 30 or 60 seconds. The default
is 1 second. Internet Quality starts at 1 second; Time Machine and System
Uptime start at 5 seconds and default to 5 and 60 seconds respectively.
Keys sharing a counter sample it at the fastest visible setting. Slower
keys redraw on the first new sample after their own interval. If a read takes
longer than its interval, the next read can start as soon as it finishes.
Tapping a refresh key during a read shows that result without starting a
second read.

Choose **History** on any chart or column key for **1** (default), **5**,
**15** or **60 minutes**. Keys can share one reading but use different windows.
The chart shows peaks in 60 time intervals plus the latest sample. The number
and column height use the live reading. History accumulates while a source
is visible; switching windows doesn't restart sampling.

In **Time chart** view, choose **Area** (the original filled graph), **Line**
or **Bars**. Each historical bar shows the peak of three adjacent intervals.
The last bar always shows the current reading. Tapping to the single column
and back preserves the graph style.

![CPU usage with the same history as an area, a line and bars](graph-preview.png)

Enable **Peak hold** to mark the highest reading in the selected history
window. A dashed line on charts or a short line across the column stays at
that level until a higher sample arrives or the peak leaves the window.
The live number and severity colors do not change. Peak hold is off by default.

Percentages use a fixed 0-100% scale. Rates use decimal bytes per second
(`1 MB/s = 1,000,000 B/s`). Both rate views scale to the highest reading in
the selected window, with a minimum scale of 1 kB/s. A full rate column means a
recent peak, not that the drive or network is saturated.

**Volume Usage** defaults to the startup disk. Click **Refresh** after mounting
another volume. Selections use mount paths; an unmounted selection shows
`OFFLINE` until it returns. A volume read that takes more than three seconds
shows `ERROR` and retries automatically. The startup disk does not wait
behind slow external volumes. `--` means the first interval is still being
measured. If you see `ERROR`, check the key's settings and the plugin logs.

## Processor keys

**CPU Usage** defaults to **All cores**. It never includes the GPU or Neural
Engine. On Apple silicon, add two more CPU keys and set **Cores** to
**Performance cores** and **Efficiency cores** to compare the groups side by
side. Each percentage measures busy time within that group.

![All CPU cores, performance cores, efficiency cores, GPU usage and Neural Engine power in both views](processor-preview.png)

**CPU Heatmap** uses the same samples as CPU Usage. Stronger tile colors mean more
busy time. **By severity** applies the percentage thresholds to each tile
independently. **P** and **E** mark performance and efficiency cores where
macOS identifies them. Other Macs show an ungrouped grid. Press to switch
the numbers from usage percentages to zero-based logical CPU IDs. Very
dense grids omit numbers rather than overlap them.

![CPU heatmap with eight performance cores and two efficiency cores, by usage and ID](heatmap-preview.png)

**Top CPU App** compares CPU time over the last sample interval for readable
processes owned by your account. It groups helpers by the outer app bundle
name and standalone processes by executable name. One fully busy core on a
10-core Mac is **10%** here, not Activity Monitor's per-core 100%. `IDLE`
means no CPU time advanced. The process scan runs off the plugin's event
loop so other keys can update while it runs. No command arguments are read.

![Top CPU App with sample single-line, wrapped and low-usage readings](topcpu-preview.png)

**GPU Usage** shows the busiest GPU reporting device utilization, not individual
GPU cores. **Neural Engine Power** shows power, not a utilization percentage.
Its scale follows the highest power over the selected window, with a minimum
of 1 W. A full column indicates a recent peak, not maximum capacity.

These keys don't require administrator access. A reading of `N/A` means the
Mac or macOS version doesn't expose a supported counter. This is different
from an idle reading of `0%` or `0 mW`. Intel Macs can still use **All cores**.

## Swap usage and memory pressure

**Swap Usage** shows the bytes macOS is using for swap, not the size of the
allocated swap files. macOS can grow those files, so the chart and column
scale to the recent peak with a minimum of 1 GiB. The default severity limits
are above 1 GiB for warning and above 4 GiB for critical. A Mac using no swap
shows `0 B`.

**Memory Pressure** shows the system's own level: **Normal** (green),
**Warning** (yellow) or **Critical** (red). The label and one to three lit
segments distinguish the levels even with a fixed color. Choose **By status**
to customize the colors. Unlike **Memory Usage**, this key does not treat
a high percentage of RAM in use as evidence of pressure.

![Normal, warning and critical memory pressure](pressure-preview.png)

## Thermal pressure

**Thermal Pressure** shows the system-wide state reported by macOS:
**Nominal**, **Fair**, **Serious** or **Critical**. It's not a temperature
or a measurement of CPU speed. Press to refresh, or choose **By status**
to customize the four colors.

![Nominal, fair, serious and critical thermal pressure](thermal-preview.png)

## Fan speed

**Fan Speed** defaults to the fastest readable fan. Add the action more than
once and select **Fan 1**, **Fan 2**, etc. to see each sensor separately.
The key reads actual RPM from AppleSMC, never the target speed, and does not
change fan controls. Stopped fans show `0 RPM`; fanless Macs and unavailable
sensors show `N/A`. Visible fan keys share one read-only sensor connection.
The plugin closes it when the last fan key disappears and resets it on wake.

Charts and columns follow the recent peak, with a minimum scale of 5,000 RPM.
The optional severity colors default to warning above 3,500 RPM and critical
above 5,000 RPM. These are display settings, not hardware limits.

## Internet quality

**Internet Quality** starts **Off** and sends no traffic until you select
Cloudflare (`1.1.1.1`) or Google (`8.8.8.8`) as the **Ping target**. Visible
keys sharing a target send at most one ICMP echo request per second together,
even when switching profiles or turning a target off and back on. Hiding the
last key for a target stops new requests; an outstanding request may finish.
The target can see your public IP address. No resource readings are sent.
The plugin uses a macOS ICMP datagram socket for each reading instead of
starting a `ping` process. It does not require administrator privileges.

Add the action multiple times to compare **Latency** (latest round trip in ms),
**Jitter** (mean absolute difference between consecutive replies in ms) and
**Packet loss** (percentage of attempts without a reply). Jitter and loss use
the last 60 attempts. `NO REPLY` means no response within one second; some
networks block ICMP even when other traffic works.

Changing **Measure** resets the warning and critical limits to their defaults:
100/200 ms for latency, 20/50 ms for jitter, and 2/5% for loss.

## Time Machine

Drag **Time Machine** onto a key to monitor backups automatically. The key
shows **Idle** between backups, **Preparing** while macOS finds changes, and
**Copying** with a percentage and progress bar when Time Machine has an estimate.
It also shows **Finishing** or **Stopping** before returning to **Idle**.

Under **Color**, select **By status** to pick colors for **Idle**, **Preparing**,
**Copying**, **Finishing**, **Stopping** and **Error**. The Copying color applies
to the percentage and progress bar, and stays the same even when the estimate
is unavailable. Error indicates a problem reading the backup status.

![Time Machine status colors: idle, preparing, copying, finishing, stopping and error](time-machine-preview.png)

Time Machine keys previously set to **By severity** now use **By status**
instead. **Default** and **Fixed color** are unchanged.

Visible Time Machine keys share one read-only `tmutil status -X` check about
every five seconds by default. **Press the key to refresh immediately.** This never
starts, stops or reschedules a backup. When no percentage is available, the
key shows the phase alone instead of guessing from the byte counts.

## Key fonts

Choose **Font** on any key to change its labels, readings, units and status
text together. The list includes the font families available on your Mac,
including fonts you've installed. Existing keys keep **Helvetica** by default.
Changing views or pasting colors leaves the font alone.

![CPU and download keys in Helvetica, Menlo, Georgia and Avenir Next](font-preview.png)

Reselect the key to refresh the list after installing or removing fonts.
If a saved family is unavailable, the key uses Helvetica without overwriting
your selection. The plugin uses local fonts; it doesn't bundle font files.

## Key colors

Choose **Dark** (the original appearance) or **Light** under **Theme** on any
key. Light mode darkens bright accents for contrast without changing your
saved colors. The theme belongs to the destination key when pasting colors.

![Dark and light keys with a peak marker, column, heatmap and pressure indicator](theme-preview.png)

Select a key in Stream Deck and choose **Color**. **Default** keeps the original
resource color and white value. **Fixed color** lets you pick one color for the
icon, label, value and graph. On resource meters, **By severity** changes all
four together using the latest reading, even when an older peak is still
visible in the time chart.

To reuse a key's active color settings, click **Copy**, select another key
and click **Paste**. Severity colors and the alert delay transfer together.
Thresholds transfer only when units match; otherwise the destination keeps
its limits. Status colors require the same action type. Default mode uses
the destination's resource color. Other settings stay unchanged. The plugin
keeps the copy until it restarts without touching the Mac clipboard.

**Alert delay** defaults to **Immediate**. Choose 5, 10, 30 or 60 seconds to
ignore short spikes. Warning and critical colors each require continuous
readings above their own limit. Colors recover immediately when the reading
falls, and the live number and graph are never delayed. Each key and heatmap
tile tracks its own delay. A missing reading or a change of top app resets
the timer. Status colors aren't delayed.

![CPU keys in both views: normal green, warning yellow, critical red and a fixed purple](color-preview.png)

| Level | CPU, GPU, memory and volume | Disk and network | Neural Engine |
| --- | --- | --- | --- |
| Normal (green) | Up to 80% | Up to 80 MB/s | Up to 0.8 W |
| Warning (yellow) | Above 80% through 90% | Above 80 through 90 MB/s | Above 0.8 through 0.9 W |
| Critical (red) | Above 90% | Above 90 MB/s | Above 0.9 W |

Click a swatch to change any color. Edit **Warning** and **Critical** to set
your own limits. Warning must be lower than critical. Thresholds use unrounded
readings, not the displayed digits. Disk and network use the selected direction's
actual MB/s, not a percentage of the chart scale. Enter Neural Engine thresholds
in watts even when the key shows milliwatts (`0.5` W = `500` mW). Each key
keeps its settings when you switch views.

## Build from source

On macOS, install Node.js 24 or later, npm and Apple's Xcode Command Line Tools.
From the repository root:

```sh
npm ci
npm run package
```

The validated installer is written to
`dist/com.tedchamb.resource-monitor.streamDeckPlugin`. `npm run build` type-checks
and builds the plugin without packaging it. `npm test` builds and runs the
calculation tests and a local Stream Deck host simulation with real Mac counters.
It does not require a physical deck or modify your Stream Deck profiles.

The [Verify build workflow](.github/workflows/verify-build.yml) runs on macOS
with Node.js 24 for pull requests and pushes to `main`. It builds, validates
and packages the plugin, checks the installer against the generated license
and notices, then runs the tests, including offline release checks. After the
tests pass, download `com.tedchamb.resource-monitor.streamDeckPlugin` directly
from **Artifacts** on the run summary. No unzipping is needed.

On pushes to `main`, the workflow also publishes the installer as a GitHub
release, but only when files that go into it (`src/`, `scripts/build.mjs`, the
`.sdPlugin` folder, `package.json`, `package-lock.json`, `tsconfig.json` or
`LICENSE`) changed since the latest `v*` tag. Changes to docs, tests or
workflows alone don't publish one, and neither does a version-only bump.
The tag points to the commit that was built, using its `package.json` version,
so the source archive and installer match the release. After publishing, the
workflow raises the patch version in `package.json`, `package-lock.json`, and
the manifest on `main` to prepare for the next release. The workflow needs
permission to push that commit to `main`.

To choose a new minor or major version, run `npm version <version> --no-git-tag-version`
and set the manifest's `Version` to the same version with `.0` appended. The
next release with installer changes will use that version.

## How readings work

Visible keys share one timer. Deadlines within 10 ms can share a wakeup,
without polling early. Internet Quality set to Off and unsupported Neural
Engine keys show their status without keeping the timer running.
System Uptime reads the Mac's uptime, not the age of the plugin.
Keys monitoring the same resource share their data, including separate upload
and download keys. Sampling stops when the last key disappears. All readings
stay on the Mac.

- CPU and throughput are differences between successive counters. Disk and
  network rates are calculated per device before summing, so a newly connected
  device's lifetime traffic is not counted as a spike.
- CPU keys share one set of time counters, grouped by logical CPU ID and
  cluster type from IOKit. GPU usage comes from the driver's device utilization
  statistic.
- Neural Engine power is the change in energy divided by elapsed time. The
  plugin uses the optional, undocumented IOReport interface: Energy Model on
  macOS 13-26 and known AppleCLPC counters on macOS 27, where Energy Model
  readings can freeze. Unknown drivers on macOS 27 show `N/A` rather than
  guessing a counter.
- RAM combines non-purgeable anonymous, wired and physically compressed pages.
- A universal Node-API module reads Mach, IOKit and network counters without
  launching command-line utilities on every tick. Network readings use `en*`
  interfaces to avoid double-counting traffic through VPN tunnels or bridges.
- The volume picker includes the startup disk and browsable mounts under
  `/Volumes`. Usage compares available blocks with total capacity, reflecting
  shared APFS free space. Finder may also count purgeable space as available.

## Data, history and privacy

All resource readings stay on your Mac. The plugin does not send telemetry,
analytics, or system metrics anywhere.

- **Live readings and app names**: Counters are read locally in memory.
  **Top CPU App** inspects readable processes owned by your user account to
  show app bundle or executable names and CPU share, without reading command
  arguments.
- **Display window vs. in-memory history**: The **History** setting (**1**,
  **5**, **15**, or **60 minutes**) controls only the chart's display window
  and peak-hold calculation. While at least one key using a source remains
  visible, the plugin retains up to **60 minutes** of compact samples (up to
  7,200 entries) in memory so you can switch to a longer window without
  restarting sampling. History is never written to disk; once the last visible
  key for a source disappears (or when Stream Deck quits), its in-memory history
  is dropped. Copied color settings likewise stay in memory only until the
  plugin restarts and never touch the Mac clipboard.
- **Stream Deck-managed settings**: Per-key preferences (display mode, refresh
  interval, history window, font, colors, thresholds, selected volume mount
  path, and ping target) are stored and managed on disk by the Elgato Stream
  Deck host app as part of your profile, not in a separate plugin database.
- **Diagnostic logs**: The plugin logs only warnings and errors via the
  Stream Deck SDK logger (such as an unavailable font, an invalid refresh
  interval, a failed counter or volume read, an unexpected network probe
  error, or a shortcut launch error). Routine resource readings, running app
  names, and ping results are not logged.
  - *Plugin diagnostic logs (SDK)*: The `@elgato/streamdeck` SDK manages these
    logs itself and writes rotating files to the `logs` folder inside the
    installed plugin directory (`com.tedchamb.resource-monitor.sdPlugin/logs/`,
    for example
    `~/Library/Application Support/com.elgato.StreamDeck/Plugins/com.tedchamb.resource-monitor.sdPlugin/logs/`
    on macOS). They are separate from the Stream Deck application logs.
  - *Stream Deck application logs*: The Stream Deck app keeps its own logs for
    the app and host processes (for example under
    `~/Library/Logs/ElgatoStreamDeck/` on macOS). Clearing these does not remove
    the plugin's SDK diagnostic logs.

### Stopping external pings and clearing data

- **Stop external pings**:
  - *Plugin setting*: Set **Ping target** back to **Off (no traffic)** on every
    **Internet Quality** key.
  - *Host control*: Remove all **Internet Quality** keys from your Stream Deck
    profiles or switch away from pages where they are visible (sampling stops
    when the last key using a target disappears).
- **Clear stored or cached data**:
  - *In-memory history and copied colors (plugin)*: Hide or remove all keys
    sharing a resource source to release its in-memory history, or restart the
    Stream Deck app to clear both history and any copied color preset.
  - *Saved key settings (Stream Deck profiles)*: Reset options in the key's
    settings panel or delete the key from your profile. These settings live in
    Stream Deck profiles, and exported profiles can include them, so
    uninstalling the plugin does not clear copies kept in exported profiles.
    A previously configured **Internet Quality** key can resume probing when
    it becomes visible again in a profile that still has a ping target.
  - *Plugin diagnostic logs (SDK)*: Quit Stream Deck, then delete only this
    plugin's log files in `com.tedchamb.resource-monitor.sdPlugin/logs/` (for
    example
    `~/Library/Application Support/com.elgato.StreamDeck/Plugins/com.tedchamb.resource-monitor.sdPlugin/logs/`
    on macOS, files named `com.tedchamb.resource-monitor.<index>.log`). Leaving
    the Stream Deck application's own logs in place does not affect this
    cleanup.

## Dependency updates

[Dependabot](.github/dependabot.yml) checks npm packages and GitHub Actions
weekly and considers new versions only after a three-day cooldown from release.
Security alerts and security-fix pull requests don't wait for the weekly check
or the cooldown.

See the [security policy](SECURITY.md) for supported versions, private
reporting and the maintainer checklist.
