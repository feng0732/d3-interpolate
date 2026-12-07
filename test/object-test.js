import assert from "node:assert";
import {it} from "vitest";
import {interpolateObject} from "d3-interpolate";

it("interpolateObject(a, b) interpolates defined properties in a and b", () => {
  assert.deepStrictEqual(interpolateObject({a: 2, b: 12}, {a: 4, b: 24})(0.5), {a: 3, b: 18});
});

it("interpolateObject(a, b) interpolates inherited properties in a and b", () => {
  function a(a) { this.a = a; }
  a.prototype.b = 12;
  assert.deepStrictEqual(interpolateObject(new a(2), {a: 4, b: 12})(0.5), {a: 3, b: 12});
  assert.deepStrictEqual(interpolateObject({a: 2, b: 12}, new a(4))(0.5), {a: 3, b: 12});
  assert.deepStrictEqual(interpolateObject(new a(4), new a(2))(0.5), {a: 3, b: 12});
});

it("interpolateObject(a, b) interpolates color properties as rgb", () => {
  assert.deepStrictEqual(interpolateObject({background: "red"}, {background: "green"})(0.5), {background: "rgb(128, 64, 0)"});
  assert.deepStrictEqual(interpolateObject({fill: "red"}, {fill: "green"})(0.5), {fill: "rgb(128, 64, 0)"});
  assert.deepStrictEqual(interpolateObject({stroke: "red"}, {stroke: "green"})(0.5), {stroke: "rgb(128, 64, 0)"});
  assert.deepStrictEqual(interpolateObject({color: "red"}, {color: "green"})(0.5), {color: "rgb(128, 64, 0)"});
});

it("interpolateObject(a, b) interpolates nested objects and arrays", () => {
  assert.deepStrictEqual(interpolateObject({foo: [2, 12]}, {foo: [4, 24]})(0.5), {foo: [3, 18]});
  assert.deepStrictEqual(interpolateObject({foo: {bar: [2, 12]}}, {foo: {bar: [4, 24]}})(0.5), {foo: {bar: [3, 18]}});
});

it("interpolateObject(a, b) ignores properties in a that are not in b", () => {
  assert.deepStrictEqual(interpolateObject({foo: 2, bar: 12}, {foo: 4})(0.5), {foo: 3});
});

it("interpolateObject(a, b) uses constant properties in b that are not in a", () => {
  assert.deepStrictEqual(interpolateObject({foo: 2}, {foo: 4, bar: 12})(0.5), {foo: 3, bar: 12});
});

it("interpolateObject(a, b) treats undefined as an empty object", () => {
  assert.deepStrictEqual(interpolateObject(NaN, {foo: 2})(0.5), {foo: 2});
  assert.deepStrictEqual(interpolateObject({foo: 2}, undefined)(0.5), {});
  assert.deepStrictEqual(interpolateObject(undefined, {foo: 2})(0.5), {foo: 2});
  assert.deepStrictEqual(interpolateObject({foo: 2}, null)(0.5), {});
  assert.deepStrictEqual(interpolateObject(null, {foo: 2})(0.5), {foo: 2});
  assert.deepStrictEqual(interpolateObject(null, NaN)(0.5), {});
});

it("interpolateObject(a, b) interpolates objects without prototype", () => {
  assert.deepStrictEqual(interpolateObject(noproto({foo: 0}), noproto({foo: 2}))(0.5), {foo: 1});
});

it("interpolateObject(a, b) reuses the outer result for every sample", () => {
  const i = interpolateObject({x: 0}, {x: 100});
  const first = i(0.25);
  assert.deepStrictEqual(first, {x: 25});
  const second = i(0.75);
  assert.strictEqual(second, first);
  assert.deepStrictEqual(second, {x: 75});
  assert.deepStrictEqual(first, {x: 75});
});

it("interpolateObject(a, b) fixes the target’s property set when the interpolator is created", () => {
  const b = {x: 10};
  const i = interpolateObject({x: 0}, b);
  assert.deepStrictEqual(Object.keys(i(0.5)), ["x"]);
  b.extra = 99;
  delete b.x;
  assert.strictEqual("extra" in i(0.5), false);
  assert.strictEqual("x" in i(0.5), true);
  assert.deepStrictEqual(i(0.5), {x: 5});
});

it("interpolateObject(a, b) omits source-only properties at every sample", () => {
  const i = interpolateObject({x: 0, gone: 7}, {x: 10});
  assert.deepStrictEqual(Object.keys(i(0.5)), ["x"]);
  assert.deepStrictEqual(i(0), {x: 0});
  assert.deepStrictEqual(i(0.5), {x: 5});
  assert.deepStrictEqual(i(1), {x: 10});
  assert.strictEqual("gone" in i(0.5), false);
});

it("interpolateObject(a, b) includes target-only properties at every sample", () => {
  const i = interpolateObject({x: 0}, {x: 10, extra: 42});
  assert.deepStrictEqual(Object.keys(i(0.5)).sort(), ["extra", "x"]);
  assert.deepStrictEqual(i(0), {x: 0, extra: 42});
  assert.deepStrictEqual(i(0.25), {x: 2.5, extra: 42});
  assert.deepStrictEqual(i(1), {x: 10, extra: 42});
});

it("interpolateObject(a, b) keeps target-only properties by reference to b", () => {
  const extra = {v: 99};
  const b = {x: 0, extra};
  const i = interpolateObject({x: 0}, b);
  b.extra = {v: 101}; // the reference is captured when the interpolator is created
  const out = i(0.5);
  assert.strictEqual(out.extra, extra);
  assert.deepStrictEqual(out.extra, {v: 99});
  extra.v = 100; // mutations through the target reference are visible
  assert.deepStrictEqual(out.extra, {v: 100});
  assert.strictEqual(i(0.75).extra, extra); // and survive resampling
});

it("interpolateObject(a, b) reuses both the outer and nested results between samples", () => {
  const a = {nested: {v: 0}};
  const b = {nested: {v: 100}};
  const i = interpolateObject(a, b);
  const first = i(0.25);
  const nested = first.nested;
  assert.deepStrictEqual(first, {nested: {v: 25}});
  assert.notStrictEqual(nested, a.nested);
  assert.notStrictEqual(nested, b.nested);
  const second = i(0.75);
  assert.strictEqual(second, first);
  assert.strictEqual(second.nested, nested);
  assert.deepStrictEqual(second, {nested: {v: 75}});
  assert.deepStrictEqual(first, {nested: {v: 75}}); // first was mutated in place
  assert.deepStrictEqual(i(0.25), {nested: {v: 25}}); // resampling is not cumulative
  assert.strictEqual(i(0.25).nested, nested);
});

it("interpolateObject(a, b) interpolates nested results across the sampling range", () => {
  const i = interpolateObject({foo: {bar: [2, 12]}}, {foo: {bar: [4, 24]}});
  assert.deepStrictEqual(i(0), {foo: {bar: [2, 12]}});
  assert.deepStrictEqual(i(0.25), {foo: {bar: [2.5, 15]}});
  assert.deepStrictEqual(i(0.5), {foo: {bar: [3, 18]}});
  assert.deepStrictEqual(i(0.75), {foo: {bar: [3.5, 21]}});
  assert.deepStrictEqual(i(1), {foo: {bar: [4, 24]}});
});

it("interpolateObject(a, b) distinguishes interpolated nested results from target-only constants", () => {
  const a = {shared: {v: 0}};
  const extra = {v: 99};
  const b = {shared: {v: 100}, extra};
  const i = interpolateObject(a, b);
  const out = i(0.5);
  assert.deepStrictEqual(out, {shared: {v: 50}, extra: {v: 99}});
  assert.notStrictEqual(out.shared, a.shared);
  assert.notStrictEqual(out.shared, b.shared);
  assert.strictEqual(out.extra, extra);
  out.shared.v = 51; // the interpolated result is owned by the interpolator
  assert.deepStrictEqual(a.shared, {v: 0});
  assert.deepStrictEqual(b.shared, {v: 100});
  out.extra.v = 100; // the target-only constant is owned by b
  assert.deepStrictEqual(extra, {v: 100});
  assert.deepStrictEqual(b.extra, {v: 100});
});

function noproto(properties) {
  return Object.assign(Object.create(null), properties);
}
