import assert from "node:assert";
import {it} from "vitest";
import {interpolateNumber, interpolateRgb, quantize} from "d3-interpolate";

it("quantize(interpolate, n) returns n uniformly-spaced samples from the specified interpolator", () => {
  assert.deepStrictEqual(quantize(interpolateNumber(0, 1), 5), [
    0 / 4,
    1 / 4,
    2 / 4,
    3 / 4,
    4 / 4
  ]);
  assert.deepStrictEqual(quantize(interpolateRgb("steelblue", "brown"), 5), [
    "rgb(70, 130, 180)",
    "rgb(94, 108, 146)",
    "rgb(118, 86, 111)",
    "rgb(141, 64, 77)",
    "rgb(165, 42, 42)"
  ]);
});

it("quantize(interpolate, n) invokes the interpolator once per sample and keeps the returned values in order", () => {
  const calls = [];
  const samples = quantize(t => {
    calls.push(t);
    return {t};
  }, 5);

  // One invocation per keyframe: the sample count is the invocation count.
  assert.strictEqual(calls.length, 5);
  assert.strictEqual(samples.length, 5);

  // Uniform parameters t = i / (n - 1): checking the full sequence, not just
  // the endpoints, catches a sampler whose middle frames are distorted.
  assert.deepStrictEqual(calls, [0, 0.25, 0.5, 0.75, 1]);
  assert.strictEqual(calls[0], 0);
  assert.strictEqual(calls[calls.length - 1], 1);

  // Each returned object is retained as-is at its own index, so the frames
  // record the parameter they were sampled at rather than the endpoint value.
  assert.deepStrictEqual(samples, [
    {t: 0},
    {t: 0.25},
    {t: 0.5},
    {t: 0.75},
    {t: 1}
  ]);
});

it("quantize(interpolate, n) does not copy the interpolator's return value", () => {
  // An exporter that mutates a reusable frame object hands back the same
  // reference on every invocation.
  const frame = {value: 0};
  const samples = quantize(t => {
    frame.value = t;
    return frame;
  }, 4);

  // The sampler stores the references it is given: every keyframe aliases the
  // same mutable object, so none of them is an independent historical frame.
  assert.strictEqual(samples.length, 4);
  assert.strictEqual(samples[0], frame);
  assert.strictEqual(samples[1], frame);
  assert.strictEqual(samples[2], frame);
  assert.strictEqual(samples[3], frame);

  // The aliasing is observable: mutating one frame mutates every frame, and
  // all frames now show the final sampled value instead of their own.
  frame.value = 42;
  assert.deepStrictEqual(samples, [
    {value: 42},
    {value: 42},
    {value: 42},
    {value: 42}
  ]);
});

it("quantize(interpolate, n) preserves distinct references when the interpolator returns a fresh object", () => {
  // The counterpart of the aliasing case: distinct returned objects stay
  // distinct. Independence is the interpolator's responsibility; the sampler
  // only retains what it is given and never clones it.
  const samples = quantize(t => ({t}), 4);

  assert.strictEqual(samples[0] === samples[1], false);
  assert.strictEqual(samples[1] === samples[2], false);
  assert.strictEqual(samples[2] === samples[3], false);
  assert.deepStrictEqual(samples, [
    {t: 0},
    {t: 1 / 3},
    {t: 2 / 3},
    {t: 1}
  ]);
});

it("quantize(interpolate, 1) samples once at the undefined parameter i / (n - 1) = NaN", () => {
  const calls = [];
  const samples = quantize(t => {
    calls.push(t);
    return {t};
  }, 1);

  // A single keyframe still produces one sample; with no interval to spread
  // over, the parameter is 0 / 0 = NaN rather than 0.
  assert.strictEqual(calls.length, 1);
  assert.ok(Object.is(calls[0], NaN));
  assert.strictEqual(samples.length, 1);
  assert.ok(Object.is(samples[0].t, NaN));
});

it("quantize(interpolate, 0) returns an empty array without invoking the interpolator", () => {
  let calls = 0;
  const samples = quantize(() => ++calls, 0);

  assert.strictEqual(calls, 0);
  assert.deepStrictEqual(samples, []);
  assert.strictEqual(samples.length, 0);
});
