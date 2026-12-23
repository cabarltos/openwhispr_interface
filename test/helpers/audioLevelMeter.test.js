const test = require("node:test");
const assert = require("node:assert/strict");

const approx = (actual, expected, tolerance = 0.01) =>
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `expected ${actual} to be within ${tolerance} of ${expected}`
  );

test("meter levels map RMS onto a dB scale with silence at the floor", async () => {
  const { rmsToDbfs, rmsToPercent } = await import("../../src/utils/audioLevel.ts");
  assert.equal(rmsToDbfs(0), -Infinity);
  approx(rmsToDbfs(1), 0);
  approx(rmsToDbfs(0.1), -20);

  assert.equal(rmsToPercent(0), 0);
  approx(rmsToPercent(1), 100);
  // -40 dBFS sits a third of the way up a -60 dB floor.
  approx(rmsToPercent(0.01), 33.33);
  // Anything under the floor pins to the bottom rather than going negative.
  assert.equal(rmsToPercent(1e-9), 0);
});
