import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "./harness.mjs";
import { fileStorage } from "../src/adapters/file-storage.js";
import { kvStorage } from "../src/adapters/kv-storage.js";
import { checkRateLimit } from "../src/core/ratelimit.js";
import { isStorage, memoryStorage } from "../src/core/storage.js";

test("storage: memory adapter honours TTL and delete", async () => {
  let now = 1000;
  const storage = memoryStorage({ now: () => now });
  await storage.put("keep", "1");
  await storage.put("short", "2", { ttlSeconds: 10 });

  assert.equal(await storage.get("keep"), "1");
  assert.equal(await storage.get("short"), "2");

  now += 10_000;
  assert.equal(await storage.get("short"), null);
  assert.equal(await storage.get("keep"), "1");

  await storage.delete("keep");
  assert.equal(await storage.get("keep"), null);
  assert.equal(isStorage(storage), true);
  assert.equal(isStorage({}), false);
});

test("storage: file adapter persists, hashes keys and honours TTL", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "claude-notesnook-"));
  try {
    let now = 1000;
    const first = fileStorage(directory, { now: () => now });
    await first.put("../../escape", "value");

    const second = fileStorage(directory, { now: () => now });
    assert.equal(await second.get("../../escape"), "value");

    const files = await readdir(directory);
    assert.equal(files.length, 1);
    assert.match(files[0], /^[0-9a-f]{64}\.json$/);
    assert.equal((await stat(path.join(directory, files[0]))).mode & 0o777, 0o600);

    await first.put("short", "x", { ttlSeconds: 5 });
    now += 5001;
    assert.equal(await second.get("short"), null);

    await second.delete("../../escape");
    assert.equal(await first.get("../../escape"), null);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("storage: KV adapter maps TTL to expirationTtl with the 60s minimum", async () => {
  const calls = [];
  const map = new Map();
  const kv = {
    async get(key) {
      calls.push(["get", key]);
      return map.has(key) ? map.get(key) : null;
    },
    async put(key, value, options) {
      calls.push(["put", key, value, options]);
      map.set(key, value);
    },
    async delete(key) {
      calls.push(["delete", key]);
      map.delete(key);
    },
  };

  const storage = kvStorage(kv);
  await storage.put("a", "1");
  await storage.put("b", "2", { ttlSeconds: 5 });
  await storage.put("c", "3", { ttlSeconds: 120 });

  assert.deepEqual(
    calls.filter((call) => call[0] === "put").map((call) => call[3]),
    [undefined, { expirationTtl: 60 }, { expirationTtl: 120 }],
  );
  assert.equal(await storage.get("b"), "2");
  await storage.delete("b");
  assert.equal(map.has("b"), false);
  assert.throws(() => kvStorage(null), /OAUTH_KV binding is missing/);
});

test("ratelimit: a fixed window allows the limit and then resets", async () => {
  const storage = memoryStorage();
  const options = { name: "test", limit: 2, windowSeconds: 60, now: 0 };
  assert.equal((await checkRateLimit(storage, options)).allowed, true);
  assert.equal((await checkRateLimit(storage, options)).allowed, true);

  const blocked = await checkRateLimit(storage, options);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfter, 60);

  assert.equal((await checkRateLimit(storage, { ...options, now: 60_000 })).allowed, true);
});
