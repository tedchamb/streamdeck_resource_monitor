// Decides whether this commit needs a release. If files that go into the
// installer changed since the latest v* tag, writes the next version into
// package.json, package-lock.json and the manifest and prints it; otherwise
// prints nothing.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const installerPaths = [
  "src", "scripts/build.mjs", "com.tedchamb.resource-monitor.sdPlugin",
  "package.json", "package-lock.json", "tsconfig.json", "LICENSE",
];
const manifestPath = "com.tedchamb.resource-monitor.sdPlugin/manifest.json";
const lockPath = "package-lock.json";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const readAt = (ref, path) => JSON.parse(git("show", `${ref}:${path}`));
const withoutVersion = (value, key) => {
  const copy = structuredClone(value);
  delete copy[key];
  return copy;
};
const parse = version => version.replace(/^v/, "").split(".").map(Number);
const newer = (a, b) => {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
};

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const current = parse(pkg.version);
const latest = git("tag", "--list", "v[0-9]*.[0-9]*.[0-9]*", "--sort=-v:refname").split("\n")[0];

let next = current;
if (latest) {
  const changed = git("diff", "--name-only", latest, "HEAD", "--", ...installerPaths)
    .split("\n").filter(Boolean);
  const otherChanges = changed.filter(path =>
    !["package.json", lockPath, manifestPath].includes(path));
  const packageChanged = JSON.stringify(withoutVersion(readAt(latest, "package.json"), "version"))
    !== JSON.stringify(withoutVersion(JSON.parse(readFileSync("package.json", "utf8")), "version"));
  const manifestChanged = JSON.stringify(withoutVersion(readAt(latest, manifestPath), "Version"))
    !== JSON.stringify(withoutVersion(JSON.parse(readFileSync(manifestPath, "utf8")), "Version"));
  const lockAtTag = readAt(latest, lockPath);
  const lockAtHead = JSON.parse(readFileSync(lockPath, "utf8"));
  const lockChanged = JSON.stringify({
    ...withoutVersion(lockAtTag, "version"),
    packages: {
      ...lockAtTag.packages,
      "": withoutVersion(lockAtTag.packages[""], "version"),
    },
  }) !== JSON.stringify({
    ...withoutVersion(lockAtHead, "version"),
    packages: {
      ...lockAtHead.packages,
      "": withoutVersion(lockAtHead.packages[""], "version"),
    },
  });
  const released = parse(latest);
  const versionRaised = newer(current, released);
  if (!otherChanges.length && !packageChanged && !manifestChanged && !lockChanged && !versionRaised) {
    process.exit(0);
  }
  const bumped = [released[0], released[1], released[2] + 1];
  next = versionRaised ? current : bumped;
}

const version = next.join(".");
pkg.version = version;
writeFileSync("package.json", `${JSON.stringify(pkg, null, 2)}\n`);
const lock = JSON.parse(readFileSync(lockPath, "utf8"));
lock.version = version;
lock.packages[""].version = version;
writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
manifest.Version = `${version}.0`;
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(version);
