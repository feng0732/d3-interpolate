import assert from "node:assert";
import {it} from "vitest";
import {interpolateBasis} from "d3-interpolate";
import {assertInDelta} from "./asserts.js";

// Independent transcription of the four cubic B-spline basis functions on a
// unit segment (sum of the four returned weights is 1). These are derived
// directly from the piecewise-cubic definition, not from src/basis.js.
function basisWeights(u) {
  const u2 = u * u, u3 = u2 * u;
  return [
    (1 - 3 * u + 3 * u2 - u3) / 6,
    (4 - 6 * u2 + 3 * u3) / 6,
    (1 + 3 * u + 3 * u2 - 3 * u3) / 6,
    u3 / 6
  ];
}

// Independent expectation for one segment built from its four surrounding
// control values a0..a3 (a0 or a3 may be phantom values at the ends). Uses the
// Taylor form of the cubic at u = 0: p(u) = p0 + p0' u + p0'' u²/2 + p0''' u³/6,
// whose coefficients are finite differences of the control values.
function segmentCubic(u, a0, a1, a2, a3) {
  const p0 = (a0 + 4 * a1 + a2) / 6;
  const d0 = (a2 - a0) / 2;
  const d2 = a0 - 2 * a1 + a2;
  const d3 = a3 - 3 * a2 + 3 * a1 - a0;
  return p0 + d0 * u + d2 * u * u / 2 + d3 * u * u * u / 6;
}

it("interpolateBasis(values) contributes an independent basis weight to each control value", () => {
  // Five control values, four unit segments. Segment i = 1 runs over
  // t in [.25, .5] with control window values[0..3]; at u = .25 all four
  // weights are nonzero and distinct, so a swapped/misplaced weight changes
  // every unit-control result below.
  const t = 0.25 + 0.25 * 0.25; // local u = .25 inside segment 1
  const expected = basisWeights(0.25);
  for (let j = 0; j < 5; ++j) {
    const values = [0, 0, 0, 0, 0];
    values[j] = 1;
    // values[4] is outside segment 1's window (values[0..3]) and has no weight.
    assertInDelta(interpolateBasis(values)(t), j <= 3 ? expected[j] : 0, 1e-12);
  }

  // At segment boundaries the trailing control of the active window has zero
  // weight, and controls outside the window contribute nothing in the segment.
  const wStart = basisWeights(0); // [1/6, 2/3, 1/6, 0]
  for (let j = 0; j < 5; ++j) {
    const values = [0, 0, 0, 0, 0];
    values[j] = 1;
    const f = interpolateBasis(values);
    // Segment 1 starts at t = .25 with window values[0..3].
    assertInDelta(f(0.25), j <= 3 ? wStart[j] : 0, 1e-12);
    // Segment 2 starts at t = .5 with window values[1..4].
    assertInDelta(f(0.5), j >= 1 ? wStart[j - 1] : 0, 1e-12);
  }

  // Weights applied to an asymmetric set of values must reproduce the explicit
  // weighted sum, catching index/weight misplacement on real (non-unit) data.
  const values = [1, 4, 2, 8, 3];
  const f = interpolateBasis(values);
  const [w0, w1, w2, w3] = basisWeights(0.25);
  assertInDelta(f(t), w0 * values[0] + w1 * values[1] + w2 * values[2] + w3 * values[3], 1e-12);
});

it("interpolateBasis(values) basis weights form a partition of unity", () => {
  // Spline of the all-ones controls must be identically one: the four basis
  // weights sum to one at every local position, in every segment including the
  // phantom-controlled end segments.
  const f = interpolateBasis([1, 1, 1, 1, 1]);
  for (let i = 0; i < 4; ++i) {
    for (const u of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1]) {
      assertInDelta(f((i + u) / 4), 1, 1e-12);
    }
  }
  for (const u of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1]) {
    assertInDelta(basisWeights(u).reduce((a, b) => a + b, 0), 1, 1e-12);
  }
});

it("interpolateBasis(values) reproduces each piecewise cubic segment independently", () => {
  const values = [1, 4, 2, 8, 3];
  const n = values.length - 1;
  const f = interpolateBasis(values);
  // Explicit control windows per segment, with the open-spline phantom values
  // v0 = 2v1 − v2 and v3 = 2v2 − v1 at the two ends.
  const windows = [
    [2 * values[0] - values[1], values[0], values[1], values[2]],
    [values[0], values[1], values[2], values[3]],
    [values[1], values[2], values[3], values[4]],
    [values[2], values[3], values[4], 2 * values[4] - values[3]]
  ];
  for (let i = 0; i < n; ++i) {
    for (const u of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1]) {
      assertInDelta(f((i + u) / n), segmentCubic(u, ...windows[i]), 1e-12);
    }
  }
});

it("interpolateBasis(values) is exactly cubic within each segment", () => {
  // A polynomial of degree at most three has a constant third finite difference
  // for equally spaced points (its fourth finite difference is zero). This
  // rejects interpolations that merely look smooth but are not piecewise
  // cubic (e.g. higher-degree or trigonometric blends).
  const values = [1, 4, 2, 8, 3];
  const n = values.length - 1;
  const f = interpolateBasis(values);
  const i = 1; // interior segment, window values[0..3]
  const h = 0.2; // local spacing; all points stay inside the segment
  const us = [0.2, 0.4, 0.6, 0.8];
  const actual = us.map(u => f((i + u) / n));
  const expected = us.map(u => segmentCubic(u, values[0], values[1], values[2], values[3]));
  const diff3 = y => y[3] - 3 * y[2] + 3 * y[1] - y[0];

  // Both the implementation and the independently derived cubic share the
  // same constant third difference, and agree pointwise.
  assertInDelta(diff3(actual), diff3(expected), 1e-12);
  for (let k = 0; k < 4; ++k) {
    assertInDelta(actual[k], expected[k], 1e-12);
  }

  // The constant equals p''' h³ where p''' is the window's third control
  // difference a3 − 3a2 + 3a1 − a0 and h is the local spacing.
  const d3 = values[3] - 3 * values[2] + 3 * values[1] - values[0];
  assertInDelta(diff3(actual), d3 * h * h * h, 1e-10);
});

it("interpolateBasis(values) is C0, C1 and C2 continuous at internal knots", () => {
  const values = [1, 4, 2, 8, 3];
  const n = values.length - 1;
  const f = interpolateBasis(values);
  const h = 1e-5;
  for (let i = 1; i < n; ++i) {
    const t = i / n;
    // Closed-form knot conditions derived from the adjoining segment cubics:
    // value: (vᵢ₋₁ + 4vᵢ + vᵢ₊₁)/6
    // first derivative (global): n(vᵢ₊₁ − vᵢ₋₁)/2
    // second derivative (global): n²(vᵢ₋₁ − 2vᵢ + vᵢ₊₁)
    const expectedValue = (values[i - 1] + 4 * values[i] + values[i + 1]) / 6;
    const expectedSlope = n * (values[i + 1] - values[i - 1]) / 2;
    const expectedCurvature = n * n * (values[i - 1] - 2 * values[i] + values[i + 1]);

    // C0: both one-sided limits equal the shared knot value.
    assertInDelta(f(t - 1e-12), expectedValue, 1e-9);
    assertInDelta(f(t), expectedValue, 1e-12);
    assertInDelta(f(t + 1e-12), expectedValue, 1e-9);

    // C1: central finite difference recovers the common first derivative.
    assertInDelta((f(t + h) - f(t - h)) / (2 * h), expectedSlope, 1e-6);

    // C2: one-sided second differences from either segment agree with each
    // other and with the closed-form second derivative.
    const leftCurvature = (f(t) - 2 * f(t - h) + f(t - 2 * h)) / (h * h);
    const rightCurvature = (f(t + 2 * h) - 2 * f(t + h) + f(t)) / (h * h);
    assertInDelta(leftCurvature, expectedCurvature, 0.05);
    assertInDelta(rightCurvature, expectedCurvature, 0.05);
    assertInDelta(leftCurvature, rightCurvature, 0.05);
  }
});

it("interpolateBasis(values) extends the first segment with phantom v0 = 2v1 − v2", () => {
  // With three values the first segment window is [2v1−v2, v1, v2, v3].
  // The phantom rule is what makes the open spline start exactly on v1 with
  // the end slope equal to the secant of the first two control values.
  const f = interpolateBasis([0, 6, 0]);
  assert.strictEqual(f(0), 0); // holds only with phantom v0 = −6
  assertInDelta(f(0.25), 2.75, 1e-12); // u = .5 of the first segment
  assertInDelta(f(0.5), 4, 1e-12);

  // First derivative at the start (global scale n = 2): local d0 = (v2 − v0)/2.
  const h = 1e-5;
  assertInDelta((f(h) - f(0)) / h, 12, 1e-4);
  // Second derivative at the start is zero under the reflection phantom rule.
  assertInDelta((f(0) - 2 * f(h) + f(2 * h)) / (h * h), 0, 0.05);

  // Direct check against the phantom-substituted segment cubic on another
  // dataset so the rule itself, rather than symmetry, is exercised.
  const g = interpolateBasis([2, 5, 9, 1]);
  const phantom0 = 2 * 2 - 5;
  for (const u of [0, 0.25, 0.5, 0.75, 1]) {
    assertInDelta(g(u / 3), segmentCubic(u, phantom0, 2, 5, 9), 1e-12);
  }
});

it("interpolateBasis(values) extends the last segment with phantom v3 = 2v2 − v1", () => {
  // Mirror image of the start rule: the spline ends exactly on the last value
  // with the end slope equal to the secant of the last two control values.
  const f = interpolateBasis([0, 6, 0]);
  assert.strictEqual(f(1), 0); // holds only with phantom v3 = −6
  assertInDelta(f(0.75), 2.75, 1e-12); // u = .5 of the last segment

  const h = 1e-5;
  assertInDelta((f(1) - f(1 - h)) / h, -12, 1e-4);
  assertInDelta((f(1) - 2 * f(1 - h) + f(1 - 2 * h)) / (h * h), 0, 0.05);

  const g = interpolateBasis([2, 5, 9, 1]);
  const phantom3 = 2 * 1 - 9;
  for (const u of [0, 0.25, 0.5, 0.75, 1]) {
    assertInDelta(g((2 + u) / 3), segmentCubic(u, 5, 9, 1, phantom3), 1e-12);
  }
});

it("interpolateBasis(values) clamps t outside [0, 1] to the end values", () => {
  const f = interpolateBasis([1, 4, 2, 8, 3]);
  for (const t of [-1, -0.5, -0.01]) {
    assert.strictEqual(f(t), 1);
  }
  for (const t of [1.01, 1.5, 2]) {
    assert.strictEqual(f(t), 3);
  }
  assert.strictEqual(f(0), 1);
  assert.strictEqual(f(1), 3);
});

it("interpolateBasis(values) with two values reduces to linear interpolation", () => {
  // With phantom v0 = 2a − b and v3 = 2b − a all quadratic/cubic terms cancel,
  // so the sole segment is exactly the straight line from a to b.
  const f = interpolateBasis([3, 7]);
  for (const t of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1]) {
    assertInDelta(f(t), 3 + 4 * t, 1e-12);
  }
});

it("interpolateBasis(values) does not pass through interior control values", () => {
  // Control values describe the open cubic spline, they are not interpolation
  // points: the value at an internal knot is (vᵢ₋₁ + 4vᵢ + vᵢ₊₁)/6, not vᵢ.
  // Treating them as pass-through points would give 2 here instead of 3.
  const f = interpolateBasis([0, 2, 10]);
  assertInDelta(f(0.5), (0 + 4 * 2 + 10) / 6, 1e-12);
  assertInDelta(f(0.5), 3, 1e-12);
});

it("interpolateBasis(values) preserves affine combinations of control values", () => {
  const values = [1, 4, 2, 8, 3];
  const scaled = interpolateBasis(values.map(v => 2 * v + 5));
  const plain = interpolateBasis(values);
  for (const t of [0, 0.13, 0.37, 0.5, 0.71, 0.88, 1]) {
    assertInDelta(scaled(t), 2 * plain(t) + 5, 1e-12);
  }
  const constant = interpolateBasis([7, 7, 7, 7]);
  for (const t of [0, 0.37, 0.5, 1]) {
    assert.strictEqual(constant(t), 7);
  }
});
