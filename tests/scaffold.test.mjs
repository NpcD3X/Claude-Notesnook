import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { test } from "./harness.mjs";
import { handle as coreHandle } from "../src/core/app.js";
import { memoryStorage } from "../src/core/storage.js";
import { testEnv } from "./helpers.mjs";

const storage = memoryStorage();
const handle = (request, env) => coreHandle(request, env, storage);

const root = new URL("../", import.meta.url);
const read = (file) => readFile(new URL(file, root), "utf8");
const exists = async (file) =>
  stat(new URL(file, root)).then(
    () => true,
    () => false,
  );

test("scaffold: LICENSE is MIT for the maintainer", async () => {
  const text = await read("LICENSE");
  assert.match(text, /^MIT License/);
  assert.match(text, /Copyright \(c\) 2026 NpcD3X/);
  assert.match(text, /WITHOUT WARRANTY/);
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

test("scaffold: Cloudflare config uses placeholders only", async () => {
  const text = await read("deploy/cloudflare/wrangler.toml");
  assert.match(text, /^name = "claude-notesnook"$/m);
  assert.match(text, /^main = "\.\.\/\.\.\/src\/adapters\/cloudflare\.js"$/m);
  assert.match(text, /^compatibility_date = "\d{4}-\d{2}-\d{2}"$/m);
  assert.doesNotMatch(text, /account_id/i);
  assert.doesNotMatch(text, /route\s*=/i);
  assert.doesNotMatch(text, /\b(api[_-]?key|secret|token)\s*=/i);
  // No public per-version preview addresses.
  assert.match(text, /^preview_urls = false$/m);
});

test("scaffold: CI workflow is named tests on Node 22 with read-only contents", async () => {
  const text = await read(".github/workflows/tests.yml");
  assert.match(text, /^name: tests$/m);
  assert.match(text, /^permissions:\n {2}contents: read$/m);
  assert.match(text, /node-version: 22/);
  assert.match(text, /pull_request:/);
  assert.match(text, /node --check src\/core\/app\.js/);
  assert.match(text, /node tests\/run\.mjs/);
});

test("scaffold: README states it is independent and used at the owner's risk", async () => {
  const text = await read("README.md");
  assert.match(text, /not made by, endorsed by or associated with Notesnook \(Streetwriters\) or Anthropic/i);
  assert.match(text, /use at your own risk/i);
  assert.match(text, /write-only/i);
  assert.match(text, /single-owner server/i);
  assert.match(text, /not tested by the maintainers/i);
  assert.match(text, /docs\/SECURITY-MODEL\.md/);
  assert.match(text, /Troubleshooting/);
  assert.match(text, /inbox\.notesnook\.com/);
  assert.match(text, /MIT/);
});

test("scaffold: .gitignore excludes local secret files", async () => {
  const text = await read(".gitignore");
  for (const entry of ["node_modules/", ".wrangler/", "data/", ".dev.vars", ".env"]) {
    assert.ok(text.split("\n").includes(entry), `${entry} is ignored`);
  }
});

test("scaffold: no local secret files are committed", async () => {
  for (const file of [".dev.vars", ".env", ".env.local", ".env.production"]) {
    assert.equal(await exists(file), false, `${file} must not exist in the repo`);
  }
});

test("scaffold: the core routes health and refuses unauthenticated MCP", async () => {
  const health = await handle(new Request("https://notes.test/healthz"), testEnv(), undefined);
  assert.equal(health.status, 200);

  for (const method of ["GET", "POST"]) {
    const res = await handle(
      new Request("https://notes.test/mcp", {
        method,
        headers: { "content-type": "application/json" },
        ...(method === "POST" ? { body: "{}" } : {}),
      }),
      testEnv(),
      undefined,
    );
    assert.equal(res.status, 401);
    assert.match(res.headers.get("www-authenticate"), /resource_metadata=/);
  }
});
