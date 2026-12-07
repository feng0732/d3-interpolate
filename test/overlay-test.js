import assert from "node:assert";
import {it} from "vitest";
import {retimedDateOverlay} from "d3-interpolate";

function utc(year, month, day, hours = 0, minutes = 0, seconds = 0, ms = 0) {
  return Date.UTC(year, month, day, hours, minutes, seconds, ms);
}

const capture = [
  [0, new Date(utc(2026, 0, 1))],
  [3, new Date(utc(2026, 0, 4, 12, 30))],
  [7, new Date(utc(2026, 0, 6, 6))],
  [11, new Date(utc(2026, 0, 9, 18))]
];

const clips = [
  {material: [0, 7], output: [0, 4], opacity: [[0, 0], [1, 1]]}, // accelerated
  {material: [11, 3], output: [4, 10], opacity: [[0, 1], [1, 0]]}, // reversed
  {material: [9, 9], output: [10, 12], opacity: [[0, 0.2], [1, 1]]} // frozen
];

it("retimedDateOverlay(description)(frame) returns the UTC capture time at the frame", () => {
  const track = retimedDateOverlay({capture, clips, rate: 1});
  assert.strictEqual(track.frameCount, 12);
  assert.strictEqual(track(0).iso, new Date(utc(2026, 0, 1)).toISOString());
  // Material time 1.75 is one quarter into the 0..7 shot: a third of the way
  // from the 3 s keyframe to the 7 s keyframe.
  const quarter = track(1);
  assert.strictEqual(quarter.materialTime, 1.75);
  // 1.75 is 0.25 of the way from time 0 to time 3, so interpolate the first
  // capture segment (which spans an unequal 3 days).
  assert.strictEqual(quarter.captureTime,
    Math.round(+new Date(utc(2026, 0, 1)) * (1 - 1.75 / 3)
        + +new Date(utc(2026, 0, 4, 12, 30)) * (1.75 / 3)));
  // The last frame of the accelerated clip, before the cut.
  assert.strictEqual(track(3).materialTime, 5.25);
  assert.strictEqual(track(3).clipIndex, 0);
});

it("retimedDateOverlay follows material time for dates and positions, but output progress for opacity", () => {
  const track = retimedDateOverlay({capture, clips, rate: 1});
  // Reversed clip: later output frames sample earlier material moments.
  assert.ok(track(4).date > track(5).date);
  assert.ok(track(5).date > track(6).date);
  // …but its fade still advances along the finished timeline.
  assert.ok(track(4).opacity > track(5).opacity);
  assert.ok(track(5).opacity > track(6).opacity);
  assert.strictEqual(track(4).progress, 0);
  assert.strictEqual(track(10).progress, 0);
  // Frozen clip: material time and date stay put while progress advances.
  assert.strictEqual(track(10).materialTime, 9);
  assert.strictEqual(track(11).materialTime, 9);
  assert.strictEqual(track(10).date.getTime(), track(11).date.getTime());
  assert.ok(track(11).opacity > track(10).opacity);
});

it("retimedDateOverlay interpolates unequally spaced capture keyframes linearly in material time", () => {
  const track = retimedDateOverlay({
    capture: [[0, new Date(utc(2026, 0, 1))], [10, new Date(utc(2026, 0, 11))]],
    clips: [{material: [0, 10], output: [0, 10]}],
    rate: 1
  });
  assert.strictEqual(track(5).captureTime, utc(2026, 0, 6));
  assert.strictEqual(track(2).captureTime, Math.round(utc(2026, 0, 1) * 0.8 + utc(2026, 0, 11) * 0.2));
  // Material times outside the keyframe span continue the nearest segment,
  // so the capture timeline stays continuous rather than snapping.
  const short = retimedDateOverlay({
    capture,
    clips: [{material: [-2, 13], output: [0, 15]}],
    rate: 1
  });
  assert.strictEqual(short(0).iso,
    new Date(utc(2026, 0, 1) - 2 * (utc(2026, 0, 4, 12, 30) - utc(2026, 0, 1)) / 3).toISOString());
  // Frame 14 samples material time 12, one unit past the last keyframe.
  assert.strictEqual(short(14).materialTime, 12);
  assert.strictEqual(short(14).iso,
    new Date(utc(2026, 0, 9, 18) + (utc(2026, 0, 9, 18) - utc(2026, 0, 6, 6)) / 4).toISOString());
});

it("retimedDateOverlay uses the rational frame rate to build the output frame grid", () => {
  const track = retimedDateOverlay({capture, clips, rate: {numerator: 24000, denominator: 1001}});
  assert.strictEqual(track.duration, 12);
  assert.strictEqual(track.frameCount, Math.ceil(12 * 24000 / 1001));
  assert.strictEqual(track.rate.numerator, 24000);
  assert.strictEqual(track.rate.denominator, 1001);
  assert.strictEqual(track(0).outputTime, 0);
  assert.strictEqual(track(1).outputTime, 1001 / 24000);
  // The frame at which the accelerated clip hands over to the reversed clip.
  const cut = track.frameCount === 0 ? 0 : 96;
  assert.ok(track(cut - 1).outputTime < 4);
  assert.ok(track(cut).outputTime >= 4);
});

it("retimedDateOverlay assigns each output frame to exactly one clip at junctions", () => {
  const track = retimedDateOverlay({capture, clips, rate: [30000, 1001]});
  let previous = -1;
  for (let frame = 0; frame < track.frameCount; ++frame) {
    const record = track(frame);
    assert.strictEqual(record.frame, frame);
    assert.ok(record.clipIndex >= previous);
    assert.ok(record.clipIndex <= 2);
    previous = record.clipIndex;
  }
  // A frame never belongs to two clips: sampling it twice gives one answer.
  const junction = track(150);
  assert.strictEqual(junction.clipIndex, track(150).clipIndex);
});

it("retimedDateOverlay.frames delivers the same frames when exported in segments", () => {
  const track = retimedDateOverlay({capture, clips, rate: [30000, 1001], width: 1280, height: 720});
  const whole = new Array(track.frameCount);
  for (let frame = 0; frame < track.frameCount; ++frame) whole[frame] = track(frame);
  const segments = [[0, 96], [96, 144], [240, track.frameCount - 240], [0, track.frameCount]];
  for (const [start, count] of segments) {
    const part = track.frames(start, count);
    assert.strictEqual(part.length, count);
    for (let i = 0; i < count; ++i) {
      assert.deepStrictEqual(part[i], whole[start + i]);
      assert.strictEqual(part[i].svg, whole[start + i].svg);
    }
  }
});

it("retimedDateOverlay is a pure function of the output frame", () => {
  const track = retimedDateOverlay({capture, clips, rate: 25});
  const first = track(137);
  // Out-of-order sampling, repeated sampling and another track do not move it.
  track(0); track(track.frameCount - 1); track(239); track(240); track(137);
  retimedDateOverlay({capture, clips, rate: [30000, 1001]})(100);
  assert.deepStrictEqual(track(137), first);
  assert.strictEqual(track(137).svg, first.svg);
  assert.strictEqual(track(137).captureTime, first.captureTime);
});

it("retimedDateOverlay snapshots the caller’s description", () => {
  const localCapture = capture.map(([time, date]) => [time, new Date(+date)]);
  const localClips = clips.map(clip => ({
    material: clip.material.slice(),
    output: clip.output.slice(),
    opacity: Array.isArray(clip.opacity) ? clip.opacity.map(value => value.slice()) : clip.opacity
  }));
  const track = retimedDateOverlay({capture: localCapture, clips: localClips, rate: 25});
  const before = JSON.stringify(track(100));

  localCapture[1][1].setTime(0);
  localCapture[1][0] = -100;
  localClips[0].output[1] = 99;
  localClips[0].material[0] = 500;
  localClips[0].opacity[0][1] = 0.9;

  assert.strictEqual(JSON.stringify(track(100)), before);
});

it("retimedDateOverlay renders a transparent SVG subtitle frame", () => {
  const track = retimedDateOverlay({
    capture,
    clips,
    rate: 1,
    size: {width: 1280, height: 720},
    style: {fontSize: 32, fill: "#ffcc00", position: {x: 100, y: 600}}
  });
  const record = track(5);
  const svg = record.svg;
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="1280" height="720" viewBox="0 0 1280 720">/);
  assert.match(svg, /<text x="100" y="600" opacity="[^"]+"/);
  assert.match(svg, /font-size="32"/);
  assert.match(svg, /fill="#ffcc00"/);
  assert.strictEqual(svg.includes("<rect"), false); // no background
  assert.strictEqual(record.text, record.iso);
  assert.strictEqual(svg.includes(record.iso), true);

  const styled = retimedDateOverlay({
    capture,
    clips,
    rate: 1,
    width: 64,
    height: 36,
    style: {text: "shoot", attributes: {"data-role": "caption"}}
  });
  assert.match(styled(0).svg, /data-role="caption"/);
  assert.match(styled(0).svg, />shoot<\/text>/);
});

it("retimedDateOverlay interpolates subtitle position in material time", () => {
  const track = retimedDateOverlay({
    capture,
    clips,
    rate: 1,
    width: 100,
    height: 100,
    style: {position: [[0, 10, 20], [11, 30, 40]]}
  });
  assert.match(track(0).svg, /x="10" y="20"/);
  // The reversed clip samples material time backwards, so the position track
  // moves backwards too.
  const start = /x="(\d+\.?\d*)" y="(\d+\.?\d*)"/.exec(track(4).svg);
  assert.deepStrictEqual([+start[1], +start[2]], [30, 40]);
  const reversed = /x="(\d+\.?\d*)" y="(\d+\.?\d*)"/.exec(track(9).svg);
  assert.ok(+reversed[1] > 10 && +reversed[1] < 30);
  assert.ok(+reversed[2] > 20 && +reversed[2] < 40);
});

it("retimedDateOverlay reports unrepresentable capture dates", () => {
  assert.throws(() => retimedDateOverlay({
    capture: [[0, new Date(NaN)]],
    clips: [{material: [0, 1], output: [0, 1]}]
  }), /unrepresentable/);
  assert.throws(() => retimedDateOverlay({
    capture: [[0, new Date(8.65e15)]],
    clips: [{material: [0, 1], output: [0, 1]}]
  }), /unrepresentable/);
  assert.throws(() => retimedDateOverlay({
    capture: [[0, new Date(0)], [0, new Date(1)]],
    clips: [{material: [0, 1], output: [0, 1]}]
  }), /strictly increasing/);
});

it("retimedDateOverlay reports conflicting clip arrangements before delivering subtitles", () => {
  assert.throws(() => retimedDateOverlay({
    capture,
    clips: [{material: [0, 1], output: [0, 2]}, {material: [1, 2], output: [1, 3]}]
  }), /overlap or leave a gap/);
  assert.throws(() => retimedDateOverlay({
    capture,
    clips: [{material: [0, 1], output: [0, 2]}, {material: [1, 2], output: [3, 4]}]
  }), /overlap or leave a gap/);
  assert.throws(() => retimedDateOverlay({
    capture,
    clips: [{material: [0, 1], output: [2, 3]}]
  }), /first clip must start/);
  assert.throws(() => retimedDateOverlay({
    capture,
    clips: [{material: [0, 1e15], output: [0, 1]}]
  }), /representable/);
  assert.throws(() => retimedDateOverlay({
    capture,
    clips: [{material: [0, 1], output: [0, 1]}],
    rate: 0
  }), /rate/);
});

it("retimedDateOverlay accepts positional and aliased descriptions", () => {
  const positional = retimedDateOverlay(
    [[0, new Date(utc(2026, 0, 1))], [10, new Date(utc(2026, 0, 11))]],
    [[0, 10, 0, 10]],
    {fps: "25/1", width: 320, height: 180}
  );
  assert.strictEqual(positional.frameCount, 250);
  const named = retimedDateOverlay({
    keyframes: {times: [0, 10], dates: [new Date(utc(2026, 0, 1)), new Date(utc(2026, 0, 11))]},
    shots: [{source: {start: 0, end: 10}, target: {start: 0, end: 10}, fade: 0.5}],
    frameRate: {num: 25, den: 1},
    size: [320, 180],
    subtitle: {x: 160, y: 170}
  });
  assert.strictEqual(named.frameCount, 250);
  assert.strictEqual(named(125).opacity, 0.5);
  assert.match(named(125).svg, /x="160" y="170"/);
  assert.strictEqual(positional(250 - 1).width, 320);
});

it("retimedDateOverlay turns fadeIn/fadeOut into output-progress opacity", () => {
  const track = retimedDateOverlay({
    capture,
    clips: [
      {material: [0, 10], output: [0, 10], fadeIn: 2, fadeOut: 1},
      {material: [10, 0], output: [10, 14], fade: [0.5, 0.5]}
    ],
    rate: 10
  });
  // Progress runs from the clip's first owned frame (0) to its last (1).
  assert.strictEqual(track(0).opacity, 0);
  assert.strictEqual(track(20).opacity, 1); // 2 s fade in complete
  assert.ok(Math.abs(track(90).opacity - 0.909090909) < 1e-6); // inside the fade out
  assert.strictEqual(track(99).opacity, 0); // fully faded at the cut
  // The reversed clip's fade runs forward along the output, not the material.
  assert.strictEqual(track(100).opacity, 0);
  assert.strictEqual(track(105).opacity, 1);
  assert.ok(Math.abs(track(138).opacity - 0.205128205) < 1e-6);
  assert.throws(() => retimedDateOverlay({
    capture,
    clips: [{material: [0, 10], output: [0, 1], fadeIn: 1, fadeOut: 1}],
    rate: 10
  }), /exceed/);
});

it("retimedDateOverlay rejects frames outside the timeline", () => {
  const track = retimedDateOverlay({capture, clips, rate: 1});
  assert.throws(() => track(-1), /outside/);
  assert.throws(() => track(track.frameCount), /outside/);
  assert.throws(() => track(1.5), /integer/);
  assert.throws(() => track.frames(0, track.frameCount + 1), /outside/);
});
