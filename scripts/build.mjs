import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { build } from "esbuild";
import addon from "node-addon-api";
import headers from "node-api-headers";
import { icon, renderKey } from "../src/key.ts";
import { metrics } from "../src/settings.ts";

const plugin = "com.tedchamb.resource-monitor.sdPlugin";
const bin = `${plugin}/bin`;
const imgs = `${plugin}/imgs`;
mkdirSync(bin, { recursive: true });
mkdirSync(imgs, { recursive: true });

execFileSync("xcrun", [
  "clang++", "-std=c++17", "-O2", "-Wall", "-Wextra",
  "-arch", "arm64", "-arch", "x86_64", "-mmacosx-version-min=13.0",
  "-isystem", addon.include_dir, "-isystem", headers.include_dir, "-DNAPI_VERSION=8",
  "-bundle", "-undefined", "dynamic_lookup", "-framework", "IOKit", "-framework", "CoreFoundation",
  "-fobjc-arc", "-framework", "Foundation", "-framework", "CoreText", "-Wl,-weak-lIOReport",
  "src/macos.cc", "src/power.mm", "src/ping.mm", "-o", `${bin}/macos.node`,
], { stdio: "inherit" });
execFileSync("codesign", ["--force", "--sign", "-", "--timestamp=none", `${bin}/macos.node`]);

writeFileSync(`${bin}/package.json`, '{"type":"commonjs"}\n');
const { metafile } = await build({
  entryPoints: ["src/plugin.ts"], outfile: `${bin}/plugin.js`, bundle: true,
  platform: "node", target: "node24", format: "cjs", external: ["./macos.node"], metafile: true,
});
await build({
  entryPoints: ["src/inspector.ts"], outfile: `${bin}/inspector.js`, bundle: true,
  platform: "browser", target: "es2022",
});

copyFileSync("LICENSE", `${bin}/LICENSE.txt`);
const packages = new Set(["node-addon-api", "node-api-headers"]);
for (const input of Object.keys(metafile.inputs)) {
  const name = input.match(/^node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1];
  if (name) packages.add(name);
}
const notices = [...packages].sort().map(name => {
  const file = name === "node-addon-api" ? "LICENSE.md" : "LICENSE";
  return `${name}\n${readFileSync(`node_modules/${name}/${file}`, "utf8")}`;
});
notices.push("macmon (AppleCLPC hardware IDs) - https://github.com/vladkens/macmon\nCopyright (c) 2024 vladkens\nMIT License (see LICENSE.txt)\n");
writeFileSync(`${bin}/THIRD-PARTY-NOTICES.txt`, notices.join("\n\n"));

for (const metric of metrics) {
  writeFileSync(`${imgs}/${metric}.svg`, icon(metric, 20));
  writeFileSync(`${imgs}/${metric}-key.svg`, renderKey(metric, {}, []));
}
writeFileSync(`${imgs}/category.svg`, icon("category", 28));
for (const [suffix, size] of [["", "256"], ["@2x", "512"]]) {
  execFileSync("sips", [
    "-s", "format", "png", "-z", size, size, "src/plugin-icon.svg", "--out", `${imgs}/plugin${suffix}.png`,
  ]);
}
