import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "./harness.mjs";

const root = new URL("../", import.meta.url);
const read = (file) => readFile(new URL(file, root), "utf8");

test("docs: README has every required section", async () => {
  const readme = await read("README.md");
  const sections = [
    "What it is, and what it is not",
    "Not affiliated",
    "How it works",
    "Before you start",
    "Step 1: create the Notesnook inbox key",
    "Step 2: choose a host",
    "Step 3: install the server",
    "Step 4: add it to Claude",
    "Step 5: test it",
    "Updating, rotating and uninstalling",
    "Troubleshooting",
    "Security, limits, configuration and FAQ",
  ];
  for (const section of sections) assert.ok(readme.includes(section), `README has: ${section}`);
  assert.match(readme, /not tested by the maintainers/i);
  assert.match(readme, /Docker not verified/i);
  assert.match(readme, /wrangler secret put NOTESNOOK_INBOX_KEY/);
  assert.match(readme, /docker compose -f deploy\/docker\/compose\.yaml/);
  assert.match(readme, /node \/opt\/claude-notesnook\/src\/adapters\/node\.js/);
  assert.match(readme, /\| `HOST` \| No \| `127\.0\.0\.1` \|/);
  assert.match(readme, /https:\/\/claude\.ai\/api\/mcp\/auth_callback|claude\.ai/);
});

test("docs: the security model covers reach, tokens and secrets", async () => {
  const text = await read("docs/SECURITY-MODEL.md");
  assert.match(text, /no anonymous write path/i);
  assert.match(text, /stolen token/i);
  assert.match(text, /refresh token/i);
  assert.match(text, /owner password/i);
  assert.match(text, /Storage holds no note content/i);
  assert.match(text, /not tested/i);
});

test("docs: the README and security model do not contain placeholder secrets", async () => {
  const files = [await read("README.md"), await read("docs/SECURITY-MODEL.md")];
  for (const text of files) {
    assert.doesNotMatch(text, /github_pat_|ghp_|sk-[A-Za-z0-9]{20,}/);
    assert.doesNotMatch(text, /(NOTESNOOK_INBOX_KEY|SIGNING_SECRET|OWNER_PASSWORD)=[A-Za-z0-9+/=_-]{32,}/);
  }
});
