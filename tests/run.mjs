// Minimal test runner. No dependencies.
//
//   node tests/run.mjs            run every suite
//   ONLY=scaffold node tests/run.mjs   run tests whose name contains "scaffold"

import { readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tests } from "./harness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const files = (await readdir(here)).filter((f) => f.endsWith(".test.mjs")).sort();

for (const file of files) await import(new URL(file, import.meta.url));

const only = (process.env.ONLY || "").trim();
const selected = only ? tests.filter((t) => t.name.includes(only)) : tests;

if (!tests.length) {
  console.error("No tests found.");
  process.exit(1);
}
if (!selected.length) {
  console.error(`No tests match ONLY=${only}`);
  process.exit(1);
}

let pass = 0;
const failures = [];
const started = Date.now();

for (const [index, t] of selected.entries()) {
  try {
    await t.fn();
    pass += 1;
    console.log(`ok ${index + 1} - ${t.name}`);
  } catch (error) {
    failures.push({ name: t.name, error });
    console.log(`not ok ${index + 1} - ${t.name}`);
    const detail = String(error?.stack || error);
    for (const line of detail.split("\n")) console.log(`  ${line}`);
  }
}

const total = selected.length;
console.log("");
console.log(`# tests ${total}`);
console.log(`# pass ${pass}`);
console.log(`# fail ${failures.length}`);
console.log(`# time ${Date.now() - started}ms`);

if (failures.length) process.exitCode = 1;
