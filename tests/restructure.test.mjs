import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { test } from "./harness.mjs";
import cloudflare from "../src/adapters/cloudflare.js";
import { MAX_REQUEST_BYTES, readBody, start } from "../src/adapters/node.js";
import { memoryStorage } from "../src/core/storage.js";
import { testEnv } from "./helpers.mjs";

const root = new URL("../", import.meta.url);
const read = (file) => readFile(new URL(file, root), "utf8");
const exists = async (file) =>
  stat(new URL(file, root)).then(
    () => true,
    () => false,
  );

test("restructure: the old single-file layout is gone", async () => {
  assert.equal(await exists("src/worker.js"), false);
  assert.equal(await exists("wrangler.toml"), false);
});

test("restructure: the core and both adapters exist", async () => {
  for (const file of [
    "src/core/app.js",
    "src/adapters/node.js",
    "src/adapters/cloudflare.js",
    "deploy/cloudflare/wrangler.toml",
    "deploy/docker/Dockerfile",
    "deploy/docker/compose.yaml",
    "deploy/docker/.env.example",
  ]) {
    assert.equal(await exists(file), true, `${file} exists`);
  }
});

test("restructure: the Cloudflare adapter passes through to the core", async () => {
  const map = new Map();
  const kv = {
    get: async (key) => map.get(key) ?? null,
    put: async (key, value) => void map.set(key, value),
    delete: async (key) => void map.delete(key),
  };
  const res = await cloudflare.fetch(
    new Request("https://notes.test/mcp", { method: "POST", headers: { "content-type": "application/json" } }),
    { ...testEnv(), OAUTH_KV: kv },
  );
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error, "unauthorized");
});

test("restructure: the Node adapter serves the core over HTTP", async () => {
  const server = await start({ env: testEnv(), storage: memoryStorage(), port: 0, host: "127.0.0.1" });
  try {
    const { port } = server.address();
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
    assert.equal(res.status, 401);
    assert.match(res.headers.get("www-authenticate"), /resource_metadata=/);
    assert.equal((await res.json()).error, "unauthorized");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("restructure: the Node adapter rejects an oversized request body", async () => {
  async function* tooBig() {
    yield Buffer.alloc(MAX_REQUEST_BYTES + 1);
  }
  await assert.rejects(readBody(tooBig()), /too large/);
});

test("restructure: the Node adapter binds loopback by default", async () => {
  const server = await start({ env: testEnv(), storage: memoryStorage(), port: 0 });
  try {
    assert.equal(server.address().address, "127.0.0.1");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("restructure: the Dockerfile runs as a non-root user with no install step", async () => {
  const text = await read("deploy/docker/Dockerfile");
  assert.match(text, /^FROM node:22-alpine$/m);
  assert.match(text, /^ENV HOST=0\.0\.0\.0$/m);
  assert.match(text, /^USER node$/m);
  assert.match(text, /^CMD \["node", "src\/adapters\/node\.js"\]$/m);
  assert.doesNotMatch(text, /npm (install|ci)/);
});

test("restructure: the compose example builds the repo and publishes on loopback", async () => {
  const text = await read("deploy/docker/compose.yaml");
  assert.match(text, /context: \.\.\/\.\./);
  assert.match(text, /dockerfile: deploy\/docker\/Dockerfile/);
  assert.match(text, /env_file:\n {6}- \.env/);
  assert.match(text, /"127\.0\.0\.1:8787:8787"/);
});

test("restructure: .dockerignore excludes local secret files", async () => {
  const text = await read(".dockerignore");
  for (const entry of [".env", ".env.*", ".dev.vars"]) {
    assert.ok(text.split("\n").includes(entry), `${entry} is ignored`);
  }
});

test("restructure: the env example contains names and placeholders only", async () => {
  const text = await read("deploy/docker/.env.example");
  for (const name of ["NOTESNOOK_INBOX_KEY", "OWNER_PASSWORD", "SIGNING_SECRET", "PUBLIC_URL"]) {
    assert.match(text, new RegExp(`^${name}=`, "m"), `${name} is documented`);
  }
  assert.doesNotMatch(text, /^NOTESNOOK_INBOX_KEY=.+$/m);
  assert.doesNotMatch(text, /^OWNER_PASSWORD=.+$/m);
  assert.doesNotMatch(text, /^SIGNING_SECRET=.+$/m);
});
