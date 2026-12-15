import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { test } from "./harness.mjs";
import worker from "../src/worker.js";

const root = new URL("../", import.meta.url);
const read = (file) => readFile(new URL(file, root), "utf8");
const exists = async (file) =>
  stat(new URL(file, root)).then(
    () => true,
    () => false,
  );

test("scaffold: LICENSE is MIT for NpcD3X", async () => {
  const text = await read("LICENSE");
  assert.match(text, /^MIT License/);
  assert.match(text, /Copyright \(c\) 2026 NpcD3X/);
  assert.match(text, /WITHOUT WARRANTY/);
  assert.doesNotMatch(text, /Dexter/);
});

test("scaffold: package.json has no dependencies and runs the tests", async () => {
  const pkg = JSON.parse(await read("package.json"));
  assert.equal(pkg.name, "claude-notesnook");
  assert.equal(pkg.private, true);
  assert.equal(pkg.license, "MIT");
  assert.equal(pkg.type, "module");
  assert.equal(pkg.scripts.test, "node tests/run.mjs");
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);
  assert.match(pkg.engines.node, /22/);
});

test("scaffold: wrangler.toml uses placeholders only", async () => {
  const text = await read("wrangler.toml");
  assert.match(text, /^name = "claude-notesnook"$/m);
  assert.match(text, /^main = "src\/worker\.js"$/m);
  assert.match(text, /^compatibility_date = "\d{4}-\d{2}-\d{2}"$/m);
  assert.doesNotMatch(text, /account_id/i);
  assert.doesNotMatch(text, /route\s*=/i);
  assert.doesNotMatch(text, /\b(api[_-]?key|secret|token)\s*=/i);
});

test("scaffold: CI workflow is named tests on Node 22 with read-only contents", async () => {
  const text = await read(".github/workflows/tests.yml");
  assert.match(text, /^name: tests$/m);
  assert.match(text, /^permissions:\n {2}contents: read$/m);
  assert.match(text, /node-version: 22/);
  assert.match(text, /pull_request:/);
  assert.match(text, /node --check src\/worker\.js/);
  assert.match(text, /node tests\/run\.mjs/);
});

test("scaffold: README states it is unofficial and used at the owner's risk", async () => {
  const text = await read("README.md");
  assert.match(text, /not affiliated with, endorsed by, or supported by Notesnook or Anthropic/i);
  assert.match(text, /use at your own risk/i);
  assert.match(text, /free plan/i);
  assert.match(text, /write-only/i);
  assert.match(text, /inbox\.notesnook\.com/);
  assert.match(text, /MIT/);
});

test("scaffold: .gitignore excludes local secret files", async () => {
  const text = await read(".gitignore");
  for (const entry of ["node_modules/", ".wrangler/", ".dev.vars", ".env"]) {
    assert.ok(text.split("\n").includes(entry), `${entry} is ignored`);
  }
});

test("scaffold: no local secret files are committed", async () => {
  for (const file of [".dev.vars", ".env", ".env.local", ".env.production"]) {
    assert.equal(await exists(file), false, `${file} must not exist in the repo`);
  }
});

test("scaffold: the placeholder worker refuses every request", async () => {
  for (const method of ["GET", "POST"]) {
    const res = await worker.fetch(new Request("https://example.com/mcp", { method }));
    assert.equal(res.status, 501);
    assert.match(res.headers.get("content-type"), /application\/json/);
    const body = await res.json();
    assert.equal(body.error, "not_implemented");
  }
});
