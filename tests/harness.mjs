// Tiny dependency-free test registry. tests/run.mjs imports every *.test.mjs
// file, then runs the tests they registered.

export const tests = [];

export function test(name, fn) {
  tests.push({ name, fn });
}
