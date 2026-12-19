import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/release-version.mjs", import.meta.url));
const plugin = "com.tedchamb.resource-monitor.sdPlugin";

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "release-version-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const run = (command, ...args) => execFileSync(command, args, {
    cwd, encoding: "utf8", stdio: "pipe",
    // Git hooks can export repository and index paths that override cwd.
    env: { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: "1" },
  }).trim();
  const git = (...args) => run("git", ...args);
  const version = mode => run(process.execPath, script, mode);
  function write(path, value) {
    const file = join(cwd, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(value));
  }
  const read = path => JSON.parse(readFileSync(join(cwd, path), "utf8"));
  function commit() {
    git("add", ".");
    git("commit", "-qm", "fixture");
  }

  git("init", "-q");
  git("config", "user.name", "Release test");
  git("config", "user.email", "test@example.invalid");
  write("package.json", { version: "1.2.3" });
  write("package-lock.json", { version: "1.2.3", packages: { "": { version: "1.2.3" } } });
  write(`${plugin}/manifest.json`, { Version: "1.2.3.0" });
  commit();
  git("tag", "v1.2.3");
  return { commit, read, version, write };
}

test("release checks ignore non-installer changes and version-only bumps, not other manifest edits", t => {
  const { commit, read, version, write } = fixture(t);
  write("README.md", "Documentation");
  write("test/example.test.mjs", "Test");
  write(".github/workflows/verify-build.yml", "Workflow");
  commit();
  assert.equal(version("check"), "");
  assert.equal(version("bump"), "1.2.4");
  assert.equal(read("package.json").version, "1.2.4");
  const lock = read("package-lock.json");
  assert.equal(lock.version, "1.2.4");
  assert.equal(lock.packages[""].version, "1.2.4");
  assert.equal(read(`${plugin}/manifest.json`).Version, "1.2.4.0");
  commit();
  assert.equal(version("check"), "");
  write(`${plugin}/manifest.json`, { Version: "1.2.4.0", Name: "New name" });
  commit();
  assert.equal(version("check"), "1.2.4");
});

test("installer changes require a higher version and consistent package, lock and manifest", t => {
  const { commit, read, version, write } = fixture(t);
  write("LICENSE", "Updated license");
  commit();
  assert.throws(() => version("check"), /above v1\.2\.3/);
  version("bump");
  commit();
  assert.equal(version("check"), "1.2.4");
  const lock = read("package-lock.json");
  lock.packages[""].version = "1.2.3";
  write("package-lock.json", lock);
  assert.throws(() => version("check"), /versions must agree/);
  lock.packages[""].version = "1.2.4";
  write("package-lock.json", lock);
  write(`${plugin}/manifest.json`, { Version: "1.2.3.0" });
  assert.throws(() => version("bump"), /versions must agree/);
});
